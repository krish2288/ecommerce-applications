import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import {
  catchError,
  forkJoin,
  map,
  Observable,
  of,
  Subject,
  switchMap,
  takeUntil,
} from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import {
  CreateInventoryRequest,
  InventoryDto,
  UpdateInventoryThresholdRequest,
} from '../../inventory/data/inventory.model';
import {
  AdminInventoryAmbiguousState,
  AdminInventoryDrawerMode,
  AdminInventoryMutationKind,
  AdminInventoryRow,
  AdminInventoryThresholdConflictState,
  ProvisionEligibilityState,
} from './admin-inventory.model';
import {
  AdminInventoryMutationRegistry,
  UnresolvedAddStockRecord,
} from './admin-inventory-mutation-registry.service';
import {
  buildInventoryRows,
  calculateExpectedAvailableStock,
  computeInventorySummary,
  detectThresholdSnapshotChange,
  extractDistinctWarehouses,
  parseAdminInventoryList,
  validateInventoryDto,
} from './admin-inventory.utils';

export type AdminInventoryListStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'malformed'
  | 'unauthorized';

export type AdminCatalogEnrichmentStatus = 'idle' | 'loading' | 'loaded' | 'partial' | 'error';

const CATALOG_ENRICHMENT_PAGE_SIZE = 100;
const MAX_CATALOG_ENRICHMENT_PAGES = 5;
const DEFINITE_REJECTION_STATUSES = new Set([400, 404, 409, 422]);

interface CapturedAdminSession {
  readonly epoch: number;
  readonly userId: number;
  readonly email: string;
}

/**
 * Route-scoped Signal store for `/admin/inventory` managing authoritative inventory reads,
 * bounded catalog enrichment, provisioning eligibility checks, atomic additive stock
 * replenishment, concurrency-safe threshold/warehouse edits, and sessionEpoch isolation.
 */
@Injectable()
export class AdminInventoryStore {
  private readonly authStore = inject(AuthStore);
  private readonly inventoryApi = inject(InventoryApiService);
  private readonly catalogApi = inject(CatalogApiService);
  private readonly registry = inject(AdminInventoryMutationRegistry);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelReads$ = new Subject<void>();
  private readonly cancelEligibility$ = new Subject<void>();
  private readonly cancelSearch$ = new Subject<void>();
  private readonly cancelMutations$ = new Subject<void>();

  private readonly _listStatus = signal<AdminInventoryListStatus>('idle');
  private readonly _listError = signal<string | null>(null);
  private readonly _inventoryRecords = signal<readonly InventoryDto[]>([]);
  private readonly _isStale = signal(false);
  private readonly _lastSyncAt = signal<string | null>(null);

  private readonly _catalogStatus = signal<AdminCatalogEnrichmentStatus>('idle');
  private readonly _catalogProducts = signal<readonly ProductDto[]>([]);
  private readonly _catalogError = signal<string | null>(null);
  private readonly _catalogScopeComplete = signal(false);

  private readonly _drawerMode = signal<AdminInventoryDrawerMode>('closed');
  private readonly _loadingTarget = signal(false);
  private readonly _adjustTargetInventory = signal<InventoryDto | null>(null);
  private readonly _adjustTargetProduct = signal<ProductDto | null>(null);

  private readonly _provisionEligibility = signal<ProvisionEligibilityState | null>(null);
  private readonly _catalogSearchResults = signal<readonly ProductDto[]>([]);
  private readonly _catalogSearchLoading = signal(false);
  private readonly _catalogSearchError = signal<string | null>(null);

  private readonly _mutatingAction = signal<AdminInventoryMutationKind | null>(null);
  private readonly _mutationError = signal<string | null>(null);
  private readonly _fieldErrors = signal<Readonly<Record<string, string>> | null>(null);
  private readonly _thresholdConflict = signal<AdminInventoryThresholdConflictState | null>(null);
  private readonly _ambiguousOutcome = signal<AdminInventoryAmbiguousState | null>(null);
  private readonly _reconciling = signal(false);
  private readonly _verifyingPersistedUnresolved = signal(false);

  private readRevision = 0;
  private eligibilityRevision = 0;
  private searchRevision = 0;
  private mutationRevision = 0;
  private activeInFlightAddStock: { readonly userId: number; readonly productId: number } | null =
    null;
  private lastEpoch: number | null = this.authStore.sessionEpoch();
  private lastUserId: number | null = this.authStore.user()?.userId ?? null;
  private lastEmail: string | null = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
  private destroyed = false;

  readonly listStatus = this._listStatus.asReadonly();
  readonly listError = this._listError.asReadonly();
  readonly inventoryRecords = this._inventoryRecords.asReadonly();
  readonly isStale = this._isStale.asReadonly();
  readonly lastSyncAt = this._lastSyncAt.asReadonly();
  readonly isLoading = computed(() => this._listStatus() === 'loading');

  readonly catalogStatus = this._catalogStatus.asReadonly();
  readonly catalogProducts = this._catalogProducts.asReadonly();
  readonly catalogError = this._catalogError.asReadonly();
  readonly catalogScopeComplete = this._catalogScopeComplete.asReadonly();

  readonly drawerMode = this._drawerMode.asReadonly();
  readonly loadingTarget = this._loadingTarget.asReadonly();
  readonly adjustTargetInventory = this._adjustTargetInventory.asReadonly();
  readonly adjustTargetProduct = this._adjustTargetProduct.asReadonly();

  readonly provisionEligibility = this._provisionEligibility.asReadonly();
  readonly catalogSearchResults = this._catalogSearchResults.asReadonly();
  readonly catalogSearchLoading = this._catalogSearchLoading.asReadonly();
  readonly catalogSearchError = this._catalogSearchError.asReadonly();

  readonly mutatingAction = this._mutatingAction.asReadonly();
  readonly isMutating = computed(() => this._mutatingAction() !== null);
  readonly mutationError = this._mutationError.asReadonly();
  readonly fieldErrors = this._fieldErrors.asReadonly();
  readonly thresholdConflict = this._thresholdConflict.asReadonly();
  readonly ambiguousOutcome = this._ambiguousOutcome.asReadonly();
  readonly reconciling = this._reconciling.asReadonly();
  readonly verifyingPersistedUnresolved = this._verifyingPersistedUnresolved.asReadonly();

  readonly unresolvedAddStockList = this.registry.unresolvedAddStockList;
  readonly storageCorrupted = this.registry.storageCorrupted;

  readonly catalogProductsById = computed<ReadonlyMap<number, ProductDto>>(() => {
    const mapById = new Map<number, ProductDto>();
    for (const product of this._catalogProducts()) {
      mapById.set(product.id, product);
    }
    return mapById;
  });

  readonly catalogAvailable = computed(
    () => this._catalogStatus() === 'loaded' || this._catalogStatus() === 'partial',
  );

  readonly rows = computed<readonly AdminInventoryRow[]>(() =>
    buildInventoryRows(
      this._inventoryRecords(),
      this.catalogProductsById(),
      this.catalogAvailable(),
    ),
  );

  readonly distinctWarehouses = computed(() =>
    extractDistinctWarehouses(this._inventoryRecords()),
  );

  readonly summary = computed(() =>
    computeInventorySummary(
      this._inventoryRecords(),
      this._catalogProducts(),
      this._catalogScopeComplete(),
      this.catalogAvailable(),
    ),
  );

  readonly unprovisionedCatalogProducts = computed<readonly ProductDto[]>(() => {
    const provisioned = new Set(this._inventoryRecords().map((item) => item.productId));
    return this._catalogProducts().filter(
      (product) =>
        (!product.status || product.status.toUpperCase() === 'ACTIVE') &&
        !provisioned.has(product.id),
    );
  });

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const isAdmin = this.authStore.isAdmin();
      const epoch = this.authStore.sessionEpoch();
      const user = this.authStore.user();
      const userId = user?.userId ?? null;
      const email = user?.email?.trim().toLowerCase() ?? null;

      untracked(() => {
        if (!authenticated || !isAdmin || userId === null || !email) {
          this.resetSessionState('unauthorized');
          return;
        }
        if (this.lastEpoch !== epoch || this.lastUserId !== userId || this.lastEmail !== email) {
          this.resetSessionState('idle');
          this.lastEpoch = epoch;
          this.lastUserId = userId;
          this.lastEmail = email;
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      if (this.activeInFlightAddStock) {
        this.registry.markInFlightAborted(
          this.activeInFlightAddStock.userId,
          this.activeInFlightAddStock.productId,
        );
        this.activeInFlightAddStock = null;
      }
      this.cancelReads$.next();
      this.cancelReads$.complete();
      this.cancelEligibility$.next();
      this.cancelEligibility$.complete();
      this.cancelSearch$.next();
      this.cancelSearch$.complete();
      this.cancelMutations$.next();
      this.cancelMutations$.complete();
      this.clearAllState('idle');
    });
  }

  unresolvedAddStockFor(productId: number): UnresolvedAddStockRecord | null {
    return this.registry.getUnresolvedAddStock(productId);
  }

  acknowledgeUnresolvedAddStock(productId: number, confirmedByAdmin: boolean): boolean {
    const cleared = this.registry.acknowledgeAndClearAddStock(productId, confirmedByAdmin);
    if (!cleared) {
      return false;
    }
    const amb = this._ambiguousOutcome();
    if (amb?.operation === 'add-stock' && amb.productId === productId) {
      this._ambiguousOutcome.set(null);
    }
    this._mutationError.set(null);
    return true;
  }

  acknowledgeCorruptedRecovery(confirmedByAdmin: boolean): boolean {
    const cleared = this.registry.acknowledgeAndResetCorruptedStorage(confirmedByAdmin);
    if (cleared) {
      this._mutationError.set(null);
    }
    return cleared;
  }

  dismissAmbiguousOutcome(): void {
    const amb = this._ambiguousOutcome();
    // Persistent unresolved add-stock warnings can ONLY be cleared by explicit acknowledgment
    if (amb?.operation === 'add-stock') {
      return;
    }
    this._ambiguousOutcome.set(null);
  }

  loadInventoryAndCatalog(preserveExistingOnFailure = false): void {
    this.syncSessionBoundary();
    this.registry.syncForCurrentSession();
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this.readRevision += 1;
    const rev = this.readRevision;
    this.cancelReads$.next();

    const hadLoaded = preserveExistingOnFailure && this._inventoryRecords().length > 0;
    if (!hadLoaded) {
      this._listStatus.set('loading');
    }
    this._listError.set(null);
    this._catalogStatus.set('loading');
    this._catalogError.set(null);

    this.inventoryApi
      .getAllInventory()
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (rawList) => {
          if (this.isStaleRead(session, rev)) {
            return;
          }
          const parsed = parseAdminInventoryList(rawList);
          if (!parsed) {
            this._isStale.set(hadLoaded);
            this._listStatus.set('malformed');
            this._listError.set(
              'Inventory Service returned an unrecognized stock payload.',
            );
            return;
          }
          this._inventoryRecords.set(parsed);
          this._listStatus.set('loaded');
          this._isStale.set(false);
          this._lastSyncAt.set(new Date().toISOString());
          this.registry.enrichDisplayMetadata(parsed);
        },
        error: (err: unknown) => {
          if (this.isStaleRead(session, rev)) {
            return;
          }
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          this._isStale.set(hadLoaded);
          this._listStatus.set(hadLoaded ? 'loaded' : 'error');
          this._listError.set(this.extractErrorMessage(err));
        },
      });

    this.fetchBoundedCatalogProducts(session, rev);
    this.verifyPersistedUnresolvedRecords(session, rev);
  }

  openProvisionDrawer(): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    this.cancelEligibility$.next();
    this.cancelSearch$.next();
    this._drawerMode.set('provision');
    this._adjustTargetInventory.set(null);
    this._adjustTargetProduct.set(null);
    this._provisionEligibility.set(null);
    this._catalogSearchResults.set([]);
    this._catalogSearchError.set(null);
    this._catalogSearchLoading.set(false);
    this.clearMutationFeedback();
  }

  openAdjustDrawer(row: AdminInventoryRow): void {
    this.syncSessionBoundary();
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    if (!Number.isSafeInteger(row.inventory.productId) || row.inventory.productId < 1) {
      this._mutationError.set('Invalid product identifier.');
      return;
    }

    this.clearMutationFeedback();
    this._drawerMode.set('adjust');
    this._loadingTarget.set(true);
    this._adjustTargetInventory.set(row.inventory);
    this._adjustTargetProduct.set(row.product);

    const existingUnresolved = this.registry.getUnresolvedAddStock(row.inventory.productId);
    if (existingUnresolved) {
      this._ambiguousOutcome.set({
        operation: 'add-stock',
        productId: existingUnresolved.productId,
        sku: existingUnresolved.sku ?? row.inventory.sku,
        requestedQuantity: existingUnresolved.requestedQuantity,
        message: existingUnresolved.message,
        reconciled: true,
        resolutionStatus:
          existingUnresolved.state === 'uncertain-refreshed' ? 'uncertain-refreshed' : 'unresolved',
        resolutionNote: existingUnresolved.resolutionNote,
        allowRetry: false,
        latestInventory: row.inventory,
      });
    }

    const reqRev = ++this.readRevision;
    this.inventoryApi
      .getInventoryByProductId(row.inventory.productId)
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (fresh) => {
          if (this.isStaleSession(session) || this.destroyed) {
            return;
          }
          const validated = validateInventoryDto(fresh);
          if (!validated) {
            this._loadingTarget.set(false);
            this._drawerMode.set('closed');
            this._mutationError.set('Inventory Service returned invalid stock details.');
            return;
          }
          this._adjustTargetInventory.set(validated);
          this._loadingTarget.set(false);
          this.mergeRecordIntoList(validated);
          const refreshedUnresolved = this.registry.getUnresolvedAddStock(validated.productId);
          if (refreshedUnresolved) {
            this.registry.applyVerificationSnapshot(session.userId, validated.productId, validated);
            const afterSnap = this.registry.getUnresolvedAddStock(validated.productId);
            if (afterSnap) {
              this._ambiguousOutcome.set({
                operation: 'add-stock',
                productId: afterSnap.productId,
                sku: afterSnap.sku ?? validated.sku,
                requestedQuantity: afterSnap.requestedQuantity,
                message: afterSnap.message,
                reconciled: true,
                resolutionStatus: 'uncertain-refreshed',
                resolutionNote: afterSnap.resolutionNote,
                allowRetry: false,
                latestInventory: validated,
              });
            }
          }
          void reqRev;
        },
        error: (err: unknown) => {
          if (this.isStaleSession(session) || this.destroyed) {
            return;
          }
          this._loadingTarget.set(false);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (this.registry.getUnresolvedAddStock(row.inventory.productId)) {
            this.registry.markVerificationFailed(session.userId, row.inventory.productId);
          }
          this._drawerMode.set('closed');
          this._adjustTargetInventory.set(null);
          this._adjustTargetProduct.set(null);
          this._mutationError.set(this.extractErrorMessage(err));
          this.loadInventoryAndCatalog(true);
        },
      });
  }

  closeDrawer(): void {
    if (this._mutatingAction() !== null) {
      return;
    }
    this.cancelEligibility$.next();
    this.cancelSearch$.next();
    this._drawerMode.set('closed');
    this._loadingTarget.set(false);
    this._adjustTargetInventory.set(null);
    this._adjustTargetProduct.set(null);
    this._provisionEligibility.set(null);
    this.clearMutationFeedback();
  }

  adoptThresholdConflictLatest(latest: InventoryDto): void {
    this._adjustTargetInventory.set(latest);
    this._thresholdConflict.set(null);
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this.mergeRecordIntoList(latest);
  }

  /**
   * Verifies single-product inventory status via `GET /api/inventory/{productId}` to distinguish
   * genuine absence (404) from an already-provisioned 0-stock record or a transient service outage.
   */
  checkProvisionEligibility(productId: number): void {
    this.syncSessionBoundary();
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      this._provisionEligibility.set(null);
      return;
    }

    this.eligibilityRevision += 1;
    const rev = this.eligibilityRevision;
    this.cancelEligibility$.next();
    this._provisionEligibility.set({
      productId,
      kind: 'checking',
      message: 'Checking authoritative Inventory Service status…',
      existingInventory: null,
    });

    this.inventoryApi
      .getInventoryByProductId(productId)
      .pipe(takeUntil(this.cancelEligibility$))
      .subscribe({
        next: (existing) => {
          if (this.isStaleSession(session) || rev !== this.eligibilityRevision) {
            return;
          }
          this.mergeRecordIntoList(existing);
          this._provisionEligibility.set({
            productId,
            kind: 'already-provisioned',
            message:
              existing.availableQuantity === 0
                ? `Inventory already exists with 0 available stock (OUT_OF_STOCK, ${existing.reservedQuantity} reserved). Use Add Stock instead of duplicate initialization.`
                : `Inventory already exists (${existing.availableQuantity} available, ${existing.reservedQuantity} reserved, ${existing.stockStatus}).`,
            existingInventory: existing,
          });
        },
        error: (err: unknown) => {
          if (this.isStaleSession(session) || rev !== this.eligibilityRevision) {
            return;
          }
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (err instanceof ApiError && err.status === 404) {
            this._provisionEligibility.set({
              productId,
              kind: 'eligible-absent',
              message: 'Verified absent in Inventory Service (404) — ready to initialize.',
              existingInventory: null,
            });
            return;
          }
          this._provisionEligibility.set({
            productId,
            kind: 'verification-error',
            message:
              'Unable to verify existing inventory status because the Inventory Service lookup failed. Do not treat this lookup failure as proof that inventory is absent.',
            existingInventory: null,
          });
        },
      });
  }

  searchCatalogProductsForProvisioning(keyword: string): void {
    this.syncSessionBoundary();
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    const trimmed = keyword.trim();
    this.cancelSearch$.next();
    if (!trimmed) {
      this._catalogSearchResults.set([]);
      this._catalogSearchError.set(null);
      this._catalogSearchLoading.set(false);
      return;
    }

    this.searchRevision += 1;
    const rev = this.searchRevision;
    this._catalogSearchLoading.set(true);
    this._catalogSearchError.set(null);

    this.catalogApi
      .searchProducts(trimmed, 0, 50)
      .pipe(takeUntil(this.cancelSearch$))
      .subscribe({
        next: (page) => {
          if (this.isStaleSession(session) || rev !== this.searchRevision) {
            return;
          }
          this._catalogSearchLoading.set(false);
          const provisionedIds = new Set(this._inventoryRecords().map((r) => r.productId));
          const activeMatches = (page.content ?? []).filter(
            (p) =>
              (!p.status || p.status.toUpperCase() === 'ACTIVE') && !provisionedIds.has(p.id),
          );
          this._catalogSearchResults.set(activeMatches);
        },
        error: (err: unknown) => {
          if (this.isStaleSession(session) || rev !== this.searchRevision) {
            return;
          }
          this._catalogSearchLoading.set(false);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          this._catalogSearchError.set(this.extractErrorMessage(err));
        },
      });
  }

  provisionInventory(
    request: CreateInventoryRequest,
    onSuccess?: (created: InventoryDto) => void,
  ): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }

    const pendingAmb = this._ambiguousOutcome();
    if (
      pendingAmb &&
      pendingAmb.operation === 'provision' &&
      !pendingAmb.allowRetry &&
      pendingAmb.productId === request.productId
    ) {
      this._mutationError.set(
        `Initialization for Product #${request.productId} (${request.sku}) is still awaiting verification.`,
      );
      return false;
    }

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('provision');
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._thresholdConflict.set(null);
    this._ambiguousOutcome.set(null);

    const payload: CreateInventoryRequest = {
      productId: request.productId,
      sku: request.sku.trim(),
      availableQuantity: request.availableQuantity,
      reorderLevel: request.reorderLevel,
      warehouseLocation: request.warehouseLocation?.trim() || null,
    };

    if (!this.verifyDispatchIdentity(session)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    this.inventoryApi
      .createInventory(payload)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: (created) => {
          if (this.isStaleMutation(session, mutRev)) {
            return;
          }
          this._mutatingAction.set(null);
          this._drawerMode.set('closed');
          this._provisionEligibility.set(null);
          this.mergeRecordIntoList(created);
          this.loadInventoryAndCatalog(true);
          onSuccess?.(created);
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(session, mutRev)) {
            return;
          }
          this._mutatingAction.set(null);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (err instanceof ApiError && err.errorCode === 'VALIDATION_ERROR' && err.fieldErrors) {
            this._fieldErrors.set(err.fieldErrors);
            this._mutationError.set(err.message);
            return;
          }
          if (err instanceof ApiError && err.status === 409) {
            this._mutationError.set(err.message);
            this.checkProvisionEligibility(payload.productId);
            this.loadInventoryAndCatalog(true);
            return;
          }
          if (this.isUncertainFailure(err)) {
            this._ambiguousOutcome.set({
              operation: 'provision',
              productId: payload.productId,
              sku: payload.sku,
              requestedReorderLevel: payload.reorderLevel,
              requestedWarehouse: payload.warehouseLocation ?? null,
              message:
                'Connection or server response was interrupted while initializing inventory. Verifying authoritative server state without retrying blindly.',
              reconciled: false,
              resolutionStatus: 'pending',
              resolutionNote: null,
              allowRetry: false,
              latestInventory: null,
            });
            this.reconcileAmbiguousOutcome();
            return;
          }
          this._mutationError.set(this.extractErrorMessage(err));
        },
      });
    return true;
  }

  addStock(
    productId: number,
    quantity: number,
    baseline: InventoryDto,
    acknowledgeUnresolvedRetry = false,
    onSuccess?: (updated: InventoryDto) => void,
  ): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      this._mutationError.set('Invalid product identifier.');
      return false;
    }
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      this._mutationError.set('Added stock quantity must be a positive whole number.');
      return false;
    }
    if (
      calculateExpectedAvailableStock(
        baseline.availableQuantity,
        quantity,
        baseline.reservedQuantity,
      ) === 'overflow'
    ) {
      this._mutationError.set(
        'Requested stock addition would exceed maximum supported physical stock capacity (2,147,483,647).',
      );
      return false;
    }

    if (this.registry.storageCorrupted()) {
      this._mutationError.set(
        'Local stock replenishment recovery storage is corrupted. Review current inventory and confirm resetting recovery storage before adding stock.',
      );
      return false;
    }

    const unresolved = this.registry.getUnresolvedAddStock(productId);
    if (unresolved && !acknowledgeUnresolvedRetry) {
      this._mutationError.set(
        `An unconfirmed +${unresolved.requestedQuantity} unit addition for ${baseline.sku} is still unresolved. Acknowledge the uncertain prior attempt before submitting another addition.`,
      );
      return false;
    }

    if (!this.verifyDispatchIdentity(session)) {
      this.wipeUnauthorizedSession('Administrator session changed before stock replenishment.');
      return false;
    }

    // Write-ahead persistence BEFORE dispatching HTTP POST /add-stock
    const beginResult = this.registry.beginInFlightAddStock(
      session.userId,
      productId,
      quantity,
      baseline.sku,
    );
    if (!beginResult.ok) {
      this._mutationError.set(beginResult.message);
      return false;
    }

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this.activeInFlightAddStock = { userId: session.userId, productId };
    this._mutatingAction.set('add-stock');
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._thresholdConflict.set(null);
    this._ambiguousOutcome.set(null);

    this.inventoryApi
      .addStock(productId, quantity)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: (updated) => {
          this.activeInFlightAddStock = null;
          if (this.isStaleMutation(session, mutRev)) {
            return;
          }
          this.registry.completeInFlightAddStock(session.userId, productId, 'confirmed');
          this._mutatingAction.set(null);
          this._adjustTargetInventory.set(updated);
          this.mergeRecordIntoList(updated);
          this.loadInventoryAndCatalog(true);
          onSuccess?.(updated);
        },
        error: (err: unknown) => {
          this.activeInFlightAddStock = null;
          if (this.isStaleMutation(session, mutRev)) {
            return;
          }
          this._mutatingAction.set(null);
          if (this.isAuthFailure(err)) {
            this.registry.completeInFlightAddStock(session.userId, productId, 'auth-rejected');
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (err instanceof ApiError && DEFINITE_REJECTION_STATUSES.has(err.status)) {
            this.registry.completeInFlightAddStock(session.userId, productId, 'rejected');
            if (err.errorCode === 'VALIDATION_ERROR' && err.fieldErrors) {
              this._fieldErrors.set(err.fieldErrors);
            }
            this._mutationError.set(err.message);
            if (err.status === 404 || err.status === 409) {
              this.loadInventoryAndCatalog(true);
            }
            return;
          }
          if (this.isUncertainFailure(err)) {
            const msg = `The response for adding +${quantity} units to ${baseline.sku} was lost or interrupted. Do not submit again blindly because stock additions apply immediately upon server receipt.`;
            this.registry.markAmbiguousAddStock(
              session.userId,
              productId,
              quantity,
              msg,
              baseline.sku,
            );
            const ambState: AdminInventoryAmbiguousState = {
              operation: 'add-stock',
              productId,
              sku: baseline.sku,
              requestedQuantity: quantity,
              baselineAvailable: baseline.availableQuantity,
              message: msg,
              reconciled: false,
              resolutionStatus: 'pending',
              resolutionNote: null,
              allowRetry: false,
              latestInventory: null,
            };
            this._ambiguousOutcome.set(ambState);
            this.reconcileAmbiguousOutcome();
            return;
          }
          this.registry.markAmbiguousAddStock(
            session.userId,
            productId,
            quantity,
            this.extractErrorMessage(err),
            baseline.sku,
          );
          this._mutationError.set(this.extractErrorMessage(err));
        },
      });

    return true;
  }

  updateThresholdAndLocation(
    productId: number,
    request: UpdateInventoryThresholdRequest,
    baseline: InventoryDto,
    forceOverwrite = false,
    onSuccess?: (updated: InventoryDto) => void,
  ): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      this._mutationError.set('Invalid product identifier.');
      return false;
    }

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('update-threshold');
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._thresholdConflict.set(null);

    const payload: UpdateInventoryThresholdRequest = {
      reorderLevel: request.reorderLevel,
      warehouseLocation: request.warehouseLocation?.trim() ?? '',
    };

    const precheck$ = forceOverwrite
      ? of<InventoryDto | null>(null)
      : this.inventoryApi.getInventoryByProductId(productId);

    precheck$
      .pipe(
        switchMap((latest) => {
          if (latest && detectThresholdSnapshotChange(baseline, latest)) {
            return of<{
              readonly kind: 'conflict';
              readonly latest: InventoryDto;
            }>({ kind: 'conflict', latest });
          }
          if (!this.verifyDispatchIdentity(session)) {
            throw new Error('Administrator session changed before saving threshold settings.');
          }
          return this.inventoryApi.updateInventoryThreshold(productId, payload).pipe(
            map((updated) => ({
              kind: 'updated' as const,
              updated,
            })),
          );
        }),
        takeUntil(this.cancelMutations$),
      )
      .subscribe({
        next: (outcome) => {
          if (this.isStaleMutation(session, mutRev)) {
            return;
          }
          this._mutatingAction.set(null);
          if (outcome.kind === 'conflict') {
            this._thresholdConflict.set({
              message:
                'Inventory changed on the server after this drawer opened (note: pre-save snapshot comparison is best-effort; available stock itself is never overwritten by threshold updates). Review the latest values before saving.',
              latestInventory: outcome.latest,
            });
            return;
          }
          this._adjustTargetInventory.set(outcome.updated);
          this.mergeRecordIntoList(outcome.updated);
          this.loadInventoryAndCatalog(true);
          onSuccess?.(outcome.updated);
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(session, mutRev)) {
            return;
          }
          this._mutatingAction.set(null);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (err instanceof ApiError && DEFINITE_REJECTION_STATUSES.has(err.status)) {
            if (err.errorCode === 'VALIDATION_ERROR' && err.fieldErrors) {
              this._fieldErrors.set(err.fieldErrors);
            }
            this._mutationError.set(err.message);
            return;
          }
          if (this.isUncertainFailure(err)) {
            this._ambiguousOutcome.set({
              operation: 'update-threshold',
              productId,
              sku: baseline.sku,
              requestedReorderLevel: payload.reorderLevel,
              requestedWarehouse: payload.warehouseLocation || null,
              message:
                'The response while saving reorder threshold and warehouse location was interrupted. Verifying authoritative server record.',
              reconciled: false,
              resolutionStatus: 'pending',
              resolutionNote: null,
              allowRetry: false,
              latestInventory: null,
            });
            this.reconcileAmbiguousOutcome();
            return;
          }
          this._mutationError.set(this.extractErrorMessage(err));
        },
      });

    return true;
  }

  reconcileAmbiguousOutcome(): void {
    const current = this._ambiguousOutcome();
    if (!current || this._reconciling()) {
      return;
    }
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this._reconciling.set(true);
    const recRev = ++this.mutationRevision;

    this.inventoryApi
      .getInventoryByProductId(current.productId)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: (latest) => {
          if (this.isStaleMutation(session, recRev)) {
            return;
          }
          this._reconciling.set(false);
          this.mergeRecordIntoList(latest);
          if (this._drawerMode() === 'adjust' && this._adjustTargetInventory()?.productId === latest.productId) {
            this._adjustTargetInventory.set(latest);
          }

          if (current.operation === 'provision') {
            this._ambiguousOutcome.set({
              ...current,
              reconciled: true,
              resolutionStatus: 'confirmed',
              resolutionNote: `Verified in Inventory Service: record for ${latest.sku} (Product #${latest.productId}) exists with ${latest.availableQuantity} available and ${latest.reservedQuantity} reserved.`,
              allowRetry: false,
              latestInventory: latest,
            });
            this.loadInventoryAndCatalog(true);
            return;
          }

          if (current.operation === 'update-threshold') {
            const targetWh = current.requestedWarehouse || null;
            const matches =
              latest.reorderLevel === current.requestedReorderLevel &&
              (latest.warehouseLocation ?? null) === targetWh;
            this._ambiguousOutcome.set({
              ...current,
              reconciled: true,
              resolutionStatus: matches ? 'confirmed' : 'conflict',
              resolutionNote: matches
                ? `Verified in Inventory Service: reorder threshold is ${latest.reorderLevel} and warehouse is "${latest.warehouseLocation ?? 'Unassigned'}".`
                : `Server holds reorder threshold ${latest.reorderLevel} and warehouse "${latest.warehouseLocation ?? 'Unassigned'}" instead of the requested values.`,
              allowRetry: !matches,
              latestInventory: latest,
            });
            this.loadInventoryAndCatalog(true);
            return;
          }

          // Additive replenishment reconciliation MUST NOT conclude success solely from an increase in availableQuantity
          const note = `Current stock shows ${latest.availableQuantity} available (${latest.reservedQuantity} reserved). Confirm with your warehouse receiving records before submitting another addition.`;
          this.registry.applyVerificationSnapshot(session.userId, latest.productId, latest, note);
          this._ambiguousOutcome.set({
            ...current,
            reconciled: true,
            resolutionStatus: 'uncertain-refreshed',
            resolutionNote: note,
            allowRetry: false,
            latestInventory: latest,
          });
          this.loadInventoryAndCatalog(true);
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(session, recRev)) {
            return;
          }
          this._reconciling.set(false);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (err instanceof ApiError && err.status === 404 && current.operation === 'provision') {
            this._ambiguousOutcome.set({
              ...current,
              reconciled: true,
              resolutionStatus: 'absent',
              resolutionNote:
                'Inventory record was NOT found when checked. You may safely retry initialization.',
              allowRetry: true,
              latestInventory: null,
            });
            return;
          }
          if (current.operation === 'add-stock') {
            this.registry.markVerificationFailed(session.userId, current.productId);
          }
          this._ambiguousOutcome.set({
            ...current,
            reconciled: true,
            resolutionStatus: 'unresolved',
            resolutionNote:
              'Unable to verify current stock balance right now. Refresh inventory and check warehouse records before submitting another stock addition.',
            allowRetry: false,
          });
        },
      });
  }

  private verifyPersistedUnresolvedRecords(session: CapturedAdminSession, rev: number): void {
    const unresolved = this.registry.unresolvedAddStockList();
    if (unresolved.length === 0) {
      this._verifyingPersistedUnresolved.set(false);
      return;
    }

    this._verifyingPersistedUnresolved.set(true);
    let pendingCount = unresolved.length;

    for (const entry of unresolved) {
      this.inventoryApi
        .getInventoryByProductId(entry.productId)
        .pipe(takeUntil(this.cancelReads$))
        .subscribe({
          next: (latest) => {
            if (this.isStaleRead(session, rev)) {
              return;
            }
            const validated = validateInventoryDto(latest);
            if (validated) {
              this.mergeRecordIntoList(validated);
              if (
                this._drawerMode() === 'adjust' &&
                this._adjustTargetInventory()?.productId === validated.productId
              ) {
                this._adjustTargetInventory.set(validated);
              }
              this.registry.applyVerificationSnapshot(session.userId, validated.productId, validated);
            } else {
              this.registry.markVerificationFailed(session.userId, entry.productId);
            }
            pendingCount -= 1;
            if (pendingCount <= 0) {
              this._verifyingPersistedUnresolved.set(false);
            }
          },
          error: (err: unknown) => {
            if (this.isStaleRead(session, rev)) {
              return;
            }
            if (this.isAuthFailure(err)) {
              this._verifyingPersistedUnresolved.set(false);
              this.wipeUnauthorizedSession(this.extractErrorMessage(err));
              return;
            }
            this.registry.markVerificationFailed(session.userId, entry.productId);
            pendingCount -= 1;
            if (pendingCount <= 0) {
              this._verifyingPersistedUnresolved.set(false);
            }
          },
        });
    }
  }

  private fetchBoundedCatalogProducts(session: CapturedAdminSession, rev: number): void {
    this.catalogApi
      .getProductSummaryPage(CATALOG_ENRICHMENT_PAGE_SIZE)
      .pipe(
        switchMap((firstPage) => {
          if (!firstPage || !Array.isArray(firstPage.content)) {
            throw new Error('Catalog returned malformed product page.');
          }
          const totalPages = Math.max(0, Math.trunc(firstPage.totalPages ?? 0));
          const pagesToFetch = Math.min(totalPages, MAX_CATALOG_ENRICHMENT_PAGES);
          if (pagesToFetch <= 1) {
            return of({
              pages: [firstPage],
              complete: totalPages <= 1,
            });
          }
          const extraRequests: Observable<PageResponse<ProductDto> | null>[] = [];
          for (let pageIndex = 1; pageIndex < pagesToFetch; pageIndex += 1) {
            extraRequests.push(
              this.catalogApi.getProducts({
                page: pageIndex,
                size: CATALOG_ENRICHMENT_PAGE_SIZE,
                sortBy: 'id',
                sortDir: 'asc',
              }),
            );
          }
          return forkJoin(extraRequests).pipe(
            map((rest) => ({
              pages: [firstPage, ...rest.filter((p): p is PageResponse<ProductDto> => p !== null)],
              complete: totalPages <= MAX_CATALOG_ENRICHMENT_PAGES,
            })),
          );
        }),
        takeUntil(this.cancelReads$),
      )
      .subscribe({
        next: ({ pages, complete }) => {
          if (this.isStaleRead(session, rev)) {
            return;
          }
          const merged = new Map<number, ProductDto>();
          for (const page of pages) {
            for (const item of page.content) {
              if (item && typeof item.id === 'number') {
                merged.set(item.id, item);
              }
            }
          }
          this._catalogProducts.set(Array.from(merged.values()));
          this._catalogScopeComplete.set(complete);
          this._catalogStatus.set(complete ? 'loaded' : 'partial');
        },
        error: (err: unknown) => {
          if (this.isStaleRead(session, rev)) {
            return;
          }
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          this._catalogStatus.set('error');
          this._catalogScopeComplete.set(false);
          this._catalogError.set(this.extractErrorMessage(err));
        },
      });
  }

  private mergeRecordIntoList(updated: InventoryDto): void {
    const existing = this._inventoryRecords();
    const index = existing.findIndex((item) => item.productId === updated.productId);
    if (index >= 0) {
      const copy = [...existing];
      copy[index] = updated;
      this._inventoryRecords.set(copy);
    } else {
      this._inventoryRecords.set([...existing, updated]);
    }
  }

  private clearMutationFeedback(): void {
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._thresholdConflict.set(null);
    this._ambiguousOutcome.set(null);
    this._reconciling.set(false);
  }

  private syncSessionBoundary(): void {
    const epoch = this.authStore.sessionEpoch();
    const user = this.authStore.user();
    const userId = user?.userId ?? null;
    const email = user?.email?.trim().toLowerCase() ?? null;
    if (this.lastEpoch !== epoch || this.lastUserId !== userId || this.lastEmail !== email) {
      this.resetSessionState('idle');
      this.lastEpoch = epoch;
      this.lastUserId = userId;
      this.lastEmail = email;
    }
  }

  private isAuthorizedAdminSession(): boolean {
    return (
      this.authStore.isAuthenticated() &&
      this.authStore.isAdmin() &&
      this.authStore.user() !== null &&
      this.authStore.getValidToken() !== null
    );
  }

  private captureAuthorizedSession(): CapturedAdminSession | null {
    if (!this.isAuthorizedAdminSession()) {
      return null;
    }
    const user = this.authStore.user();
    const email = user?.email?.trim().toLowerCase() ?? null;
    if (!user || !email) {
      return null;
    }
    return {
      epoch: this.authStore.sessionEpoch(),
      userId: user.userId,
      email,
    };
  }

  private verifyDispatchIdentity(session: CapturedAdminSession): boolean {
    return !this.isStaleSession(session) && !this.destroyed;
  }

  private isStaleSession(session: CapturedAdminSession): boolean {
    const currentEmail = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
    return (
      !this.isAuthorizedAdminSession() ||
      this.authStore.sessionEpoch() !== session.epoch ||
      this.authStore.user()?.userId !== session.userId ||
      currentEmail !== session.email
    );
  }

  private isStaleRead(session: CapturedAdminSession, rev: number): boolean {
    return this.destroyed || rev !== this.readRevision || this.isStaleSession(session);
  }

  private isStaleMutation(session: CapturedAdminSession, rev: number): boolean {
    return this.destroyed || rev !== this.mutationRevision || this.isStaleSession(session);
  }

  private wipeUnauthorizedSession(message: string): void {
    this.readRevision += 1;
    this.eligibilityRevision += 1;
    this.searchRevision += 1;
    this.mutationRevision += 1;
    if (this.activeInFlightAddStock) {
      this.registry.markInFlightAborted(
        this.activeInFlightAddStock.userId,
        this.activeInFlightAddStock.productId,
      );
      this.activeInFlightAddStock = null;
    }
    this.cancelReads$.next();
    this.cancelEligibility$.next();
    this.cancelSearch$.next();
    this.cancelMutations$.next();
    this.registry.syncForCurrentSession();
    this.clearAllState('unauthorized');
    this._listError.set(message);
  }

  private resetSessionState(targetStatus: AdminInventoryListStatus): void {
    this.readRevision += 1;
    this.eligibilityRevision += 1;
    this.searchRevision += 1;
    this.mutationRevision += 1;
    if (this.activeInFlightAddStock) {
      this.registry.markInFlightAborted(
        this.activeInFlightAddStock.userId,
        this.activeInFlightAddStock.productId,
      );
      this.activeInFlightAddStock = null;
    }
    this.cancelReads$.next();
    this.cancelEligibility$.next();
    this.cancelSearch$.next();
    this.cancelMutations$.next();
    this.clearAllState(targetStatus);
  }

  private clearAllState(targetStatus: AdminInventoryListStatus): void {
    this._listStatus.set(targetStatus);
    this._listError.set(null);
    this._inventoryRecords.set([]);
    this._isStale.set(false);
    this._lastSyncAt.set(null);
    this._catalogStatus.set('idle');
    this._catalogProducts.set([]);
    this._catalogError.set(null);
    this._catalogScopeComplete.set(false);
    this._drawerMode.set('closed');
    this._loadingTarget.set(false);
    this._adjustTargetInventory.set(null);
    this._adjustTargetProduct.set(null);
    this._provisionEligibility.set(null);
    this._catalogSearchResults.set([]);
    this._catalogSearchError.set(null);
    this._catalogSearchLoading.set(false);
    this._mutatingAction.set(null);
    this.clearMutationFeedback();
  }

  private isAuthFailure(err: unknown): boolean {
    return err instanceof ApiError && (err.status === 401 || err.status === 403);
  }

  private isUncertainFailure(err: unknown): boolean {
    if (!(err instanceof ApiError)) {
      return true;
    }
    if (err.isNetworkError || err.status === 0 || err.status === 408) {
      return true;
    }
    if (DEFINITE_REJECTION_STATUSES.has(err.status) || this.isAuthFailure(err)) {
      return false;
    }
    return err.status >= 500 || err.kind === 'NETWORK' || err.kind === 'GATEWAY' || err.kind === 'SERVER';
  }

  private extractErrorMessage(err: unknown): string {
    if (err instanceof ApiError) {
      return err.message;
    }
    if (err instanceof Error && err.message.trim().length > 0) {
      return err.message;
    }
    return 'Unable to reach Inventory Service right now.';
  }
}
