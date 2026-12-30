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
import { CatalogApiService, ProductNameSearch } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import {
  CreateInventoryRequest,
  InventoryDto,
  InventoryPage,
  UpdateInventoryThresholdRequest,
} from '../../inventory/data/inventory.model';
import {
  AdminInventoryAmbiguousState,
  AdminInventoryDrawerMode,
  AdminInventoryMutationKind,
  AdminInventoryRow,
  AdminInventoryQuery,
  AdminInventoryThresholdConflictState,
  InventoryProduct,
  ProvisionEligibilityState,
} from './admin-inventory.model';
import {
  AdminInventoryMutationRegistry,
  UnresolvedAddStockRecord,
} from './admin-inventory-mutation-registry.service';
import {
  AdminSessionTracker,
  CapturedAdminSession,
  extractAdminErrorMessage,
  isAuthFailureError,
  isUncertainApiError,
} from './admin-session.utils';
import {
  buildInventoryRows,
  calculateExpectedAvailableStock,
  computeInventorySummary,
  detectThresholdSnapshotChange,
  createDefaultAdminInventoryQuery,
  inventoryPageView,
  parseInventoryPage,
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

const NO_NAME_FILTER: ProductNameSearch = { matches: [], tooMany: false };
const CATALOG_ENRICHMENT_PAGE_SIZE = 100;
const MAX_CATALOG_ENRICHMENT_PAGES = 5;
const DEFINITE_REJECTION_STATUSES = new Set([400, 404, 409, 422]);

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
  private readonly page = signal<InventoryPage | null>(null);
  private currentQuery = createDefaultAdminInventoryQuery();
  private readonly _isStale = signal(false);
  private readonly _lastSyncAt = signal<string | null>(null);

  private readonly _catalogStatus = signal<AdminCatalogEnrichmentStatus>('idle');
  private readonly _catalogProducts = signal<readonly ProductDto[]>([]);
  private readonly _catalogError = signal<string | null>(null);
  private readonly _catalogScopeComplete = signal(false);
  private readonly nameSearch = signal<ProductNameSearch | null>(NO_NAME_FILTER);

  private readonly _drawerMode = signal<AdminInventoryDrawerMode>('closed');
  private readonly _loadingTarget = signal(false);
  private readonly _adjustTargetInventory = signal<InventoryDto | null>(null);
  private readonly _adjustTargetProduct = signal<InventoryProduct | null>(null);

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

  private readonly sessionTracker = new AdminSessionTracker(this.authStore, {
    requireValidToken: true,
    normalizeEmail: true,
  });
  private readRevision = 0;
  private eligibilityRevision = 0;
  private searchRevision = 0;
  private mutationRevision = 0;
  private activeInFlightAddStock: { readonly userId: number; readonly productId: number } | null =
    null;

  readonly listStatus = this._listStatus.asReadonly();
  readonly listError = this._listError.asReadonly();
  readonly inventoryRecords = computed(() => this.page()?.content ?? []);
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

  readonly nameSearchWarning = computed(() => {
    const result = this.nameSearch();
    if (!result) return 'Product name search is unavailable. Results cover SKU, product ID and warehouse only.';
    return result.tooMany
      ? 'More than 500 active product names match. Enter a more specific name. Current results cover SKU, product ID and warehouse only.'
      : null;
  });

  readonly catalogProductsById = computed<ReadonlyMap<number, InventoryProduct>>(() => {
    const products = new Map<number, InventoryProduct>(this._catalogProducts().map((p) => [p.id, p]));
    // A matching product may be outside the preview used for provisioning.
    const names = new Map(this.nameSearch()?.matches.map((p) => [p.id, p.name]));
    for (const { productId, sku } of this.inventoryRecords()) {
      const name = names.get(productId);
      if (!name) continue;
      const preview = products.get(productId);
      products.set(productId, {
        id: productId, name, sku,
        imageUrl: preview?.imageUrl ?? null, categoryName: preview?.categoryName ?? null,
      });
    }
    return products;
  });

  readonly catalogAvailable = computed(
    () => this._catalogStatus() === 'loaded' || this._catalogStatus() === 'partial',
  );

  readonly rows = computed<readonly AdminInventoryRow[]>(() =>
    buildInventoryRows(
      this.inventoryRecords(),
      this.catalogProductsById(),
      this.catalogAvailable(),
    ),
  );

  readonly view = computed(() => inventoryPageView(this.rows(), this.page()));

  readonly distinctWarehouses = computed(() =>
    [...(this.page()?.warehouses ?? [])].sort((a, b) => a.localeCompare(b)),
  );

  readonly summary = computed(() =>
    computeInventorySummary(
      this.page(), this._catalogProducts(),
      this._catalogScopeComplete() && this.catalogAvailable() && !this._isStale(),
    ),
  );

  readonly unprovisionedCatalogProducts = computed<readonly ProductDto[]>(() => {
    const page = this.page();
    if (!page || this._listStatus() !== 'loaded' || this._isStale() || !this.catalogAvailable()) return [];
    const provisioned = new Set(page.provisionedIds);
    return this._catalogProducts().filter(
      (product) =>
        (!product.status || product.status.toUpperCase() === 'ACTIVE') &&
        !provisioned.has(product.id),
    );
  });

  constructor() {
    effect(() => {
      this.authStore.isAuthenticated();
      this.authStore.isAdmin();
      this.authStore.sessionEpoch();
      this.authStore.user();

      untracked(() => {
        this.syncSessionBoundary();
      });
    });

    this.destroyRef.onDestroy(() => {
      this.sessionTracker.markDestroyed();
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

  loadInventoryAndCatalog(preserveExistingOnFailure = false, query?: AdminInventoryQuery): void {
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

    if (query) this.currentQuery = query;
    const active = this.currentQuery;
    const hadLoaded = preserveExistingOnFailure && this._listStatus() === 'loaded';
    if (!hadLoaded) {
      this._listStatus.set('loading');
      this._isStale.set(false);
    }
    this._listError.set(null);
    const reuseCatalog = query && this.catalogAvailable();
    const products$ = reuseCatalog ? of(this._catalogProducts()) : this.fetchBoundedCatalogProducts();
    const names$ = active.q
      ? this.catalogApi.findProductNames(active.q).pipe(
          catchError((err: unknown) => {
            if (this.isAuthFailure(err)) throw err;
            return of(null);
          }),
        )
      : of(NO_NAME_FILTER);
    forkJoin({ products: products$, names: names$ })
      .pipe(
        switchMap(({ products, names }) => {
          const catalogIds = products.map((product) => product.id);
          const nameMatches = names?.matches.map((p) => p.id) ?? [];
          const { q, ...filters } = active;
          return this.inventoryApi.getAdminPage({ ...filters, search: q, catalogIds, nameMatches }).pipe(
            map((page) => ({ parsed: parseInventoryPage(page, active, new Set(catalogIds)), names })),
          );
        }),
        takeUntil(this.cancelReads$),
      )
      .subscribe({
        next: ({ parsed, names }) => {
          if (this.isStaleRead(session, rev)) {
            return;
          }
          if (!parsed) {
            this._isStale.set(hadLoaded);
            this._listStatus.set('malformed');
            this._listError.set(
              'Inventory Service returned an unrecognized stock payload.',
            );
            return;
          }
          this.nameSearch.set(names);
          this.page.set(parsed);
          this._listStatus.set('loaded');
          this._isStale.set(false);
          this._lastSyncAt.set(new Date().toISOString());
          this.registry.enrichDisplayMetadata(parsed.content);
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

    this.verifyPersistedUnresolvedRecords(session, rev);
  }

  openProvisionDrawer(): void {
    this.syncSessionBoundary();
    if (!this.sessionTracker.isAuthorizedAdmin()) {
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

  openAdjustDrawer(productId: number): void {
    this.syncSessionBoundary();
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      this._mutationError.set('Invalid product identifier.');
      return;
    }

    this.cancelEligibility$.next();
    const cached = this.inventoryRecords().find((item) => item.productId === productId) ?? null;
    this.clearMutationFeedback();
    this._drawerMode.set('adjust');
    this._loadingTarget.set(true);
    this._adjustTargetInventory.set(cached);
    this._adjustTargetProduct.set(this.catalogProductsById().get(productId) ?? null);

    const existingUnresolved = this.registry.getUnresolvedAddStock(productId);
    if (existingUnresolved) {
      this._ambiguousOutcome.set({
        operation: 'add-stock',
        productId: existingUnresolved.productId,
        sku: existingUnresolved.sku ?? cached?.sku ?? `Product #${productId}`,
        requestedQuantity: existingUnresolved.requestedQuantity,
        message: existingUnresolved.message,
        reconciled: true,
        resolutionStatus:
          existingUnresolved.state === 'uncertain-refreshed' ? 'uncertain-refreshed' : 'unresolved',
        resolutionNote: existingUnresolved.resolutionNote,
        allowRetry: false,
        latestInventory: cached,
      });
    }

    this.inventoryApi
      .getInventoryByProductId(productId)
      .pipe(takeUntil(this.cancelEligibility$))
      .subscribe({
        next: (fresh) => {
          if (this.isStaleSession(session) || this.sessionTracker.isDestroyed) {
            return;
          }
          const validated = validateInventoryDto(fresh);
          if (!validated || validated.productId !== productId) {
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
        },
        error: (err: unknown) => {
          if (this.isStaleSession(session) || this.sessionTracker.isDestroyed) {
            return;
          }
          this._loadingTarget.set(false);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          if (this.registry.getUnresolvedAddStock(productId)) {
            this.registry.markVerificationFailed(session.userId, productId);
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
    this._catalogSearchResults.set([]);
    this._catalogSearchLoading.set(true);
    this._catalogSearchError.set(null);

    this.catalogApi
      .searchProducts(trimmed, 0, 50)
      .pipe(
        switchMap((page) => {
          const active = page.content.filter((p) => !p.status || p.status.toUpperCase() === 'ACTIVE');
          if (!active.length) return of([]);
          return this.inventoryApi.getProvisionedIds(active.map((p) => p.id)).pipe(
            map((ids) => active.filter((p) => !ids.has(p.id))),
          );
        }),
        takeUntil(this.cancelSearch$),
      )
      .subscribe({
        next: (activeMatches) => {
          if (this.isStaleSession(session) || rev !== this.searchRevision) {
            return;
          }
          this._catalogSearchLoading.set(false);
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

  private fetchBoundedCatalogProducts(): Observable<readonly ProductDto[]> {
    this._catalogStatus.set('loading');
    this._catalogError.set(null);
    return this.catalogApi
      .getProducts({ page: 0, size: CATALOG_ENRICHMENT_PAGE_SIZE, sortBy: 'id', sortDir: 'asc' })
      .pipe(
        switchMap((firstPage) => {
          if (firstPage.size !== CATALOG_ENRICHMENT_PAGE_SIZE || firstPage.number !== 0) {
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
          const extraRequests: Observable<PageResponse<ProductDto>>[] = [];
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
              pages: [firstPage, ...rest],
              complete: totalPages <= MAX_CATALOG_ENRICHMENT_PAGES,
            })),
          );
        }),
        map(({ pages, complete }) => {
          const merged = new Map<number, ProductDto>();
          for (const page of pages) {
            for (const item of page.content) {
              if (!Number.isSafeInteger(item?.id) || item.id < 1 || typeof item.name !== 'string') {
                throw new Error('Invalid catalog product.');
              }
              merged.set(item.id, item);
            }
          }
          if (merged.size > CATALOG_ENRICHMENT_PAGE_SIZE * MAX_CATALOG_ENRICHMENT_PAGES) {
            throw new Error('Catalog exceeded the inventory preview limit.');
          }
          const products = Array.from(merged.values());
          const full = complete && products.length === pages[0].totalElements;
          this._catalogProducts.set(products);
          this._catalogScopeComplete.set(full);
          this._catalogStatus.set(full ? 'loaded' : 'partial');
          return products;
        }),
        catchError((err: unknown) => {
          if (this.isAuthFailure(err)) throw err;
          this._catalogProducts.set([]);
          this._catalogStatus.set('error');
          this._catalogScopeComplete.set(false);
          this._catalogError.set(this.extractErrorMessage(err));
          return of([]);
        }),
      );
  }

  private mergeRecordIntoList(updated: InventoryDto): void {
    // A drawer lookup can refer to an item outside the current filter or page.
    this.page.update((page) => {
      if (!page) return null;
      const content = page.content.map((row) => row.productId === updated.productId ? updated : row);
      const provisionedIds = page.provisionedIds.includes(updated.productId)
        ? page.provisionedIds : [...page.provisionedIds, updated.productId];
      return { ...page, content, provisionedIds };
    });
  }

  private clearMutationFeedback(): void {
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._thresholdConflict.set(null);
    this._ambiguousOutcome.set(null);
    this._reconciling.set(false);
  }

  private syncSessionBoundary(): void {
    this.sessionTracker.syncBoundary({
      onUnauthorized: () => this.resetSessionState('unauthorized'),
      onSessionChanged: () => this.resetSessionState('idle'),
    });
  }

  private captureAuthorizedSession(): CapturedAdminSession | null {
    return this.sessionTracker.captureAuthorizedSession();
  }

  private verifyDispatchIdentity(session: CapturedAdminSession): boolean {
    return this.sessionTracker.isSessionCurrent(session);
  }

  private isStaleSession(session: CapturedAdminSession): boolean {
    return this.sessionTracker.isStaleSession(session);
  }

  private isStaleRead(session: CapturedAdminSession, rev: number): boolean {
    return this.sessionTracker.isDestroyed || rev !== this.readRevision || this.isStaleSession(session);
  }

  private isStaleMutation(session: CapturedAdminSession, rev: number): boolean {
    return this.sessionTracker.isDestroyed || rev !== this.mutationRevision || this.isStaleSession(session);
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
    this.page.set(null);
    this.nameSearch.set(NO_NAME_FILTER);
    this.currentQuery = createDefaultAdminInventoryQuery();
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
    return isAuthFailureError(err);
  }

  private isUncertainFailure(err: unknown): boolean {
    return isUncertainApiError(err, DEFINITE_REJECTION_STATUSES);
  }

  private extractErrorMessage(err: unknown): string {
    return extractAdminErrorMessage(err, 'Unable to reach Inventory Service right now.');
  }
}
