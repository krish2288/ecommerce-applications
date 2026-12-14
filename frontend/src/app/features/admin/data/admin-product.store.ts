import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { catchError, forkJoin, Observable, of, Subject, switchMap, takeUntil } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  CatalogApiService,
  CreateProductRequest,
  UpdateProductRequest,
} from '../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../catalog/data/category.model';
import { ProductDto } from '../../catalog/data/product.model';
import {
  AdminProductAmbiguousState,
  AdminProductConflictState,
  AdminProductDrawerMode,
  AdminProductMutationKind,
  AdminProductQuery,
} from './admin-product.model';
import {
  createDefaultAdminProductQuery,
  detectProductSnapshotConflict,
  doesProductMatchCreateRequest,
  doesProductMatchUpdateRequest,
  isValidProductDto,
} from './admin-product.utils';

export type AdminProductListStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'malformed'
  | 'unauthorized';

/**
 * Route-scoped Signal store for `/admin/products` coordinating server-driven listing,
 * strict query/category state, conflict-checked updates, ambiguous-mutation reconciliation,
 * duplicate-submit locking, and immediate cleanup on logout/account switch.
 */
@Injectable()
export class AdminProductStore {
  private readonly authStore = inject(AuthStore);
  private readonly catalogApi = inject(CatalogApiService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelReads$ = new Subject<void>();
  private readonly cancelMutations$ = new Subject<void>();

  private readonly _query = signal<AdminProductQuery>(createDefaultAdminProductQuery());
  private readonly _listStatus = signal<AdminProductListStatus>('idle');
  private readonly _listError = signal<string | null>(null);
  private readonly _items = signal<readonly ProductDto[]>([]);
  private readonly _totalElements = signal(0);
  private readonly _totalPages = signal(0);
  private readonly _lastListSyncAt = signal<string | null>(null);
  private readonly _outOfRangePage = signal<number | null>(null);

  private readonly _categories = signal<readonly CategoryDto[]>([]);
  private readonly _categoriesLoaded = signal(false);
  private readonly _categoriesError = signal<string | null>(null);

  private readonly _drawerMode = signal<AdminProductDrawerMode>('closed');
  private readonly _loadingEditTarget = signal(false);
  private readonly _editingProduct = signal<ProductDto | null>(null);

  private readonly _mutatingAction = signal<AdminProductMutationKind | null>(null);
  private readonly _mutationError = signal<string | null>(null);
  private readonly _fieldErrors = signal<Readonly<Record<string, string>> | null>(null);
  private readonly _conflictState = signal<AdminProductConflictState | null>(null);
  private readonly _ambiguousOutcome = signal<AdminProductAmbiguousState | null>(null);
  private readonly _reconciling = signal(false);

  private readRevision = 0;
  private mutationRevision = 0;
  private lastEpoch: number | null = this.authStore.sessionEpoch();
  private lastUserId: number | null = this.authStore.user()?.userId ?? null;
  private lastEmail: string | null = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
  private destroyed = false;

  readonly query = this._query.asReadonly();
  readonly listStatus = this._listStatus.asReadonly();
  readonly listError = this._listError.asReadonly();
  readonly items = this._items.asReadonly();
  readonly totalElements = this._totalElements.asReadonly();
  readonly totalPages = this._totalPages.asReadonly();
  readonly lastListSyncAt = this._lastListSyncAt.asReadonly();
  readonly outOfRangePage = this._outOfRangePage.asReadonly();

  readonly categories = this._categories.asReadonly();
  readonly categoriesLoaded = this._categoriesLoaded.asReadonly();
  readonly categoriesError = this._categoriesError.asReadonly();

  readonly drawerMode = this._drawerMode.asReadonly();
  readonly loadingEditTarget = this._loadingEditTarget.asReadonly();
  readonly editingProduct = this._editingProduct.asReadonly();

  readonly mutatingAction = this._mutatingAction.asReadonly();
  readonly isMutating = computed(() => this._mutatingAction() !== null);
  readonly mutationError = this._mutationError.asReadonly();
  readonly fieldErrors = this._fieldErrors.asReadonly();
  readonly conflictState = this._conflictState.asReadonly();
  readonly ambiguousOutcome = this._ambiguousOutcome.asReadonly();
  readonly reconciling = this._reconciling.asReadonly();

  readonly isSearchActive = computed(() => this._query().q.trim().length > 0);
  readonly isLoading = computed(() => this._listStatus() === 'loading');

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const isAdmin = this.authStore.isAdmin();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || !isAdmin || userId === null) {
          this.resetSessionState('unauthorized');
          return;
        }
        if (this.lastEpoch !== epoch || this.lastUserId !== userId) {
          this.resetSessionState('idle');
          this.lastEpoch = epoch;
          this.lastUserId = userId;
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.cancelReads$.next();
      this.cancelReads$.complete();
      this.cancelMutations$.next();
      this.cancelMutations$.complete();
      this.clearAllState('idle');
    });
  }

  loadCategories(force = false): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    if (this._categoriesLoaded() && !force) {
      return;
    }

    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    if (userId === null) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this.catalogApi
      .getCategories()
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (raw) => {
          if (this.isStaleSession(epoch, userId)) {
            return;
          }
          if (!Array.isArray(raw)) {
            this._categoriesError.set('Categories response had an unexpected format.');
            return;
          }
          const activeOnly = raw.filter(
            (cat) =>
              cat &&
              typeof cat.id === 'number' &&
              Number.isSafeInteger(cat.id) &&
              cat.id > 0 &&
              typeof cat.name === 'string' &&
              cat.name.trim().length > 0 &&
              (cat.status === undefined ||
                cat.status === null ||
                String(cat.status).toUpperCase() === 'ACTIVE'),
          );
          this._categories.set(activeOnly);
          this._categoriesLoaded.set(true);
          this._categoriesError.set(null);
        },
        error: (err: unknown) => {
          if (this.isStaleSession(epoch, userId)) {
            return;
          }
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          this._categoriesError.set(this.extractErrorMessage(err));
        },
      });
  }

  loadProducts(nextQuery: AdminProductQuery): void {
    this.syncSessionBoundary();
    this._query.set(nextQuery);
    this._outOfRangePage.set(null);

    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    if (userId === null) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this.readRevision += 1;
    const rev = this.readRevision;
    this.cancelReads$.next();
    this._listStatus.set('loading');
    this._listError.set(null);

    const request$ = this.buildListObservable(nextQuery);
    request$.pipe(takeUntil(this.cancelReads$)).subscribe({
      next: (page) => {
        if (this.isStaleRead(epoch, userId, rev)) {
          return;
        }
        if (
          !page ||
          !Array.isArray(page.content) ||
          !Number.isSafeInteger(page.totalElements) ||
          page.totalElements < 0 ||
          !Number.isSafeInteger(page.totalPages) ||
          page.totalPages < 0 ||
          !page.content.every(isValidProductDto)
        ) {
          this._items.set([]);
          this._totalElements.set(0);
          this._totalPages.set(0);
          this._listStatus.set('malformed');
          this._listError.set('Catalog service returned an unexpected product page format.');
          return;
        }

        if (nextQuery.page > 0 && page.content.length === 0) {
          const recoveredPage = page.totalPages > 0 ? Math.max(0, page.totalPages - 1) : 0;
          if (recoveredPage !== nextQuery.page) {
            this._outOfRangePage.set(recoveredPage);
          }
        }

        this._items.set(page.content);
        this._totalElements.set(page.totalElements);
        this._totalPages.set(page.totalPages);
        this._listStatus.set('loaded');
        this._listError.set(null);
        this._lastListSyncAt.set(new Date().toISOString());
      },
      error: (err: unknown) => {
        if (this.isStaleRead(epoch, userId, rev)) {
          return;
        }
        if (this.isAuthFailure(err)) {
          this.wipeUnauthorizedSession(this.extractErrorMessage(err));
          return;
        }
        this._listStatus.set('error');
        this._listError.set(this.extractErrorMessage(err));
      },
    });
  }

  refreshCurrentList(): void {
    this.loadProducts(this._query());
  }

  openCreateDrawer(): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    this.clearMutationFeedback();
    this._editingProduct.set(null);
    this._loadingEditTarget.set(false);
    this._drawerMode.set('create');
    if (!this._categoriesLoaded()) {
      this.loadCategories(true);
    }
  }

  openEditDrawer(productId: number): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      this._mutationError.set('Invalid product identifier.');
      return;
    }

    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    if (userId === null) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this.clearMutationFeedback();
    this._editingProduct.set(null);
    this._loadingEditTarget.set(true);
    this._drawerMode.set('edit');
    if (!this._categoriesLoaded()) {
      this.loadCategories(true);
    }

    this.catalogApi
      .getProductById(productId)
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (product) => {
          if (this.isStaleSession(epoch, userId)) {
            return;
          }
          this._loadingEditTarget.set(false);
          if (!isValidProductDto(product)) {
            this._mutationError.set('Loaded product details were malformed.');
            this._drawerMode.set('closed');
            return;
          }
          if (String(product.status).toUpperCase() !== 'ACTIVE') {
            this._mutationError.set(
              `Product "${product.name}" (${product.sku}) is ${product.status}. Catalog reactivation is unsupported.`,
            );
            this._drawerMode.set('closed');
            this.refreshCurrentList();
            return;
          }
          this._editingProduct.set(product);
        },
        error: (err: unknown) => {
          if (this.isStaleSession(epoch, userId)) {
            return;
          }
          this._loadingEditTarget.set(false);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          this._drawerMode.set('closed');
          this._mutationError.set(this.extractErrorMessage(err));
          this.refreshCurrentList();
        },
      });
  }

  adoptConflictLatestProduct(latest: ProductDto): void {
    this._editingProduct.set(latest);
    this._conflictState.set(null);
    this._mutationError.set(null);
    this._fieldErrors.set(null);
  }

  closeDrawer(): void {
    if (this._mutatingAction() !== null) {
      return;
    }
    this._drawerMode.set('closed');
    this._loadingEditTarget.set(false);
    this._editingProduct.set(null);
    this.clearMutationFeedback();
  }

  fetchAuthoritativeTarget(productId: number): Observable<ProductDto | null> {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession() || !Number.isSafeInteger(productId) || productId < 1) {
      return of(null);
    }
    return this.catalogApi.getProductById(productId).pipe(
      catchError((err: unknown) => {
        if (this.isAuthFailure(err)) {
          this.wipeUnauthorizedSession(this.extractErrorMessage(err));
        } else {
          this._mutationError.set(this.extractErrorMessage(err));
        }
        return of(null);
      }),
    );
  }

  createProduct(request: CreateProductRequest, onSuccess?: (created: ProductDto) => void): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }
    const epoch = this.authStore.sessionEpoch();
    const user = this.authStore.user();
    const userId = user?.userId ?? null;
    const email = user?.email?.trim().toLowerCase() ?? null;
    if (userId === null || !email) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }

    const normalizedSku = request.sku.trim();
    const pendingAmbiguous = this._ambiguousOutcome();
    if (
      pendingAmbiguous &&
      pendingAmbiguous.kind === 'create' &&
      !pendingAmbiguous.allowRetry &&
      pendingAmbiguous.sku?.toUpperCase() === normalizedSku.toUpperCase()
    ) {
      this._mutationError.set(
        `Creation outcome for SKU ${normalizedSku} is still unverified (${pendingAmbiguous.resolutionStatus}). Verify or explicitly acknowledge catalog state before repeating.`,
      );
      return false;
    }

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('create');
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);

    const payload: CreateProductRequest = {
      ...request,
      sku: normalizedSku,
      name: request.name.trim(),
      brand: request.brand?.trim() || null,
      description: request.description?.trim() || null,
      imageUrl: request.imageUrl?.trim() || null,
    };

    if (!this.verifyDispatchIdentity(epoch, userId, email)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    this.catalogApi
      .createProduct(payload)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: (created) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          this._drawerMode.set('closed');
          this._editingProduct.set(null);
          this.refreshCurrentList();
          onSuccess?.(created);
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          this.handleMutationError('create', err, null, normalizedSku, payload, null);
        },
      });
    return true;
  }

  updateProduct(
    productId: number,
    request: UpdateProductRequest,
    baseline: ProductDto,
    onSuccess?: (updated: ProductDto) => void,
  ): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    if (!Number.isSafeInteger(productId) || productId < 1) {
      this._mutationError.set('Invalid product identifier.');
      return false;
    }
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }
    if (String(baseline.status).toUpperCase() !== 'ACTIVE') {
      this._mutationError.set(
        `Product ${baseline.sku} is ${baseline.status}; catalog reactivation is unsupported.`,
      );
      return false;
    }
    const epoch = this.authStore.sessionEpoch();
    const user = this.authStore.user();
    const userId = user?.userId ?? null;
    const email = user?.email?.trim().toLowerCase() ?? null;
    if (userId === null || !email) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('update');
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);

    // Strictly omit `status` so stale edits can never re-activate an INACTIVE catalog record,
    // and preserve `undefined` on omitted optional fields rather than wiping them with empty strings.
    const sanitizedPayload: UpdateProductRequest = {
      ...(request.name !== undefined ? { name: request.name.trim() } : {}),
      ...(request.description !== undefined
        ? { description: request.description?.trim() ?? '' }
        : {}),
      ...(request.categoryId !== undefined ? { categoryId: request.categoryId } : {}),
      ...(request.brand !== undefined ? { brand: request.brand?.trim() ?? '' } : {}),
      ...(request.price !== undefined ? { price: request.price } : {}),
      ...(request.discountPercentage !== undefined
        ? { discountPercentage: request.discountPercentage }
        : {}),
      ...(request.imageUrl !== undefined ? { imageUrl: request.imageUrl?.trim() ?? '' } : {}),
    };

    if (!this.verifyDispatchIdentity(epoch, userId, email)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    let putDispatched = false;

    // Best-effort pre-PUT freshness check (not atomic optimistic locking because ProductDTO exposes no version/ETag).
    this.catalogApi
      .getProductById(productId)
      .pipe(
        switchMap((latest) => {
          if (
            this.isStaleMutation(epoch, userId, mutRev, email) ||
            !this.verifyDispatchIdentity(epoch, userId, email)
          ) {
            return of(null);
          }
          if (!isValidProductDto(latest)) {
            throw new Error('Server returned malformed product details during pre-update check.');
          }
          if (String(latest.status).toUpperCase() !== 'ACTIVE') {
            this._conflictState.set({
              productId,
              latestProduct: latest,
              message: `Product ${latest.sku} is no longer ACTIVE (${latest.status}). Edit save aborted to prevent unintended state changes or reactivation.`,
            });
            this.refreshCurrentList();
            return of(null);
          }
          if (detectProductSnapshotConflict(baseline, latest)) {
            this._conflictState.set({
              productId,
              latestProduct: latest,
              message:
                'Best-effort server comparison detected newer values after you opened this product (not atomic locking). Review the latest server snapshot before saving.',
            });
            return of(null);
          }
          putDispatched = true;
          return this.catalogApi.updateProduct(productId, sanitizedPayload);
        }),
        takeUntil(this.cancelMutations$),
      )
      .subscribe({
        next: (updated) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          if (!updated) {
            return;
          }
          this._drawerMode.set('closed');
          this._editingProduct.set(null);
          this.refreshCurrentList();
          onSuccess?.(updated);
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          if (!putDispatched) {
            if (this.isAuthFailure(err)) {
              this.wipeUnauthorizedSession(this.extractErrorMessage(err));
              return;
            }
            this._mutationError.set(
              `Pre-update freshness check failed before saving: ${this.extractErrorMessage(err)}`,
            );
            return;
          }
          this.handleMutationError('update', err, productId, baseline.sku, null, sanitizedPayload);
        },
      });
    return true;
  }

  deactivateProduct(product: ProductDto, onSuccess?: () => void): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    if (!Number.isSafeInteger(product.id) || product.id < 1) {
      this._mutationError.set('Invalid product identifier.');
      return false;
    }
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }
    const epoch = this.authStore.sessionEpoch();
    const user = this.authStore.user();
    const userId = user?.userId ?? null;
    const email = user?.email?.trim().toLowerCase() ?? null;
    if (userId === null || !email) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('deactivate');
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._ambiguousOutcome.set(null);

    if (!this.verifyDispatchIdentity(epoch, userId, email)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    this.catalogApi
      .deactivateProduct(product.id)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: () => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          if (this._editingProduct()?.id === product.id) {
            this._drawerMode.set('closed');
            this._editingProduct.set(null);
          }
          const currentQuery = this._query();
          const remainingOnPage = this._items().filter((item) => item.id !== product.id).length;
          if (remainingOnPage === 0 && currentQuery.page > 0) {
            this._outOfRangePage.set(currentQuery.page - 1);
            this.loadProducts({ ...currentQuery, page: currentQuery.page - 1 });
          } else {
            this.refreshCurrentList();
          }
          onSuccess?.();
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          this.handleMutationError('deactivate', err, product.id, product.sku, null, null);
        },
      });
    return true;
  }

  reconcileAmbiguousOutcome(): void {
    const ambiguous = this._ambiguousOutcome();
    if (!ambiguous || this._reconciling()) {
      return;
    }
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    const epoch = this.authStore.sessionEpoch();
    const user = this.authStore.user();
    const userId = user?.userId ?? null;
    const email = user?.email?.trim().toLowerCase() ?? null;
    if (userId === null || !email) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this._reconciling.set(true);

    if (ambiguous.kind === 'create' && ambiguous.submittedCreate) {
      const submitted = ambiguous.submittedCreate;
      const targetSku = submitted.sku.trim();
      const targetName = submitted.name.trim();
      forkJoin({
        searchPage: this.catalogApi
          .searchProducts(targetName, 0, 20)
          .pipe(catchError(() => of(null))),
        latestPage: this.catalogApi
          .getProducts({ page: 0, size: 20, sortBy: 'createdAt', sortDir: 'desc' })
          .pipe(catchError(() => of(null))),
      })
        .pipe(takeUntil(this.cancelReads$))
        .subscribe(({ searchPage, latestPage }) => {
          if (this.isStaleSession(epoch, userId, email)) {
            return;
          }
          this._reconciling.set(false);
          if (searchPage === null && latestPage === null) {
            this._ambiguousOutcome.set({
              ...ambiguous,
              reconciled: false,
              resolutionStatus: 'unresolved',
              allowRetry: false,
              resolutionNote:
                'Verification lookup failed before reading active catalog pages. Retry verification before repeating creation.',
            });
            return;
          }

          const candidates = [
            ...(searchPage?.content ?? []),
            ...(latestPage?.content ?? []),
          ];
          const skuMatches = candidates.filter(
            (item) => item.sku.trim().toUpperCase() === targetSku.toUpperCase(),
          );
          const exactMatch = skuMatches.find((item) =>
            doesProductMatchCreateRequest(item, submitted),
          );

          if (exactMatch) {
            this._ambiguousOutcome.set({
              ...ambiguous,
              reconciled: true,
              resolutionStatus: 'confirmed',
              allowRetry: false,
              productId: exactMatch.id,
              resolutionNote: `Confirmed created in catalog: "${exactMatch.name}" (${exactMatch.sku}, ID #${exactMatch.id}) matching submitted price and category.`,
            });
            this._drawerMode.set('closed');
            this._editingProduct.set(null);
            this.refreshCurrentList();
          } else if (skuMatches.length > 0) {
            const conflicting = skuMatches[0];
            this._fieldErrors.set({
              ...(this._fieldErrors() ?? {}),
              sku: `Existing product "${conflicting.name}" (#${conflicting.id}) already uses SKU ${conflicting.sku} with different values.`,
            });
            this._ambiguousOutcome.set({
              ...ambiguous,
              reconciled: true,
              resolutionStatus: 'sku-mismatch',
              allowRetry: false,
              productId: conflicting.id,
              resolutionNote: `Found existing ACTIVE product #${conflicting.id} (${conflicting.sku}: "${conflicting.name}") whose fields differ from your submission. Creation of your submitted payload was NOT confirmed; inspect the existing item or change SKU.`,
            });
          } else {
            this._ambiguousOutcome.set({
              ...ambiguous,
              reconciled: false,
              resolutionStatus: 'unresolved',
              allowRetry: false,
              resolutionNote: `Unresolved: SKU ${targetSku} did not appear in bounded name search or latest 20 active listings. Because /api/products/search does not search SKU directly and only page 1 is bounded, this does NOT prove creation failed. Refresh/inspect the catalog or edit the SKU; automatic retry for this SKU remains blocked until dismissed.`,
            });
          }
        });
      return;
    }

    if (ambiguous.productId && ambiguous.productId > 0) {
      this.catalogApi
        .getProductById(ambiguous.productId)
        .pipe(takeUntil(this.cancelReads$))
        .subscribe({
          next: (serverProduct) => {
            if (this.isStaleSession(epoch, userId, email)) {
              return;
            }
            this._reconciling.set(false);
            if (!isValidProductDto(serverProduct)) {
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: false,
                resolutionStatus: 'unresolved',
                allowRetry: false,
                resolutionNote: 'Verification returned malformed product data. Refresh listing manually.',
              });
              return;
            }
            if (ambiguous.kind === 'deactivate') {
              const deactivated = String(serverProduct.status).toUpperCase() !== 'ACTIVE';
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: true,
                resolutionStatus: deactivated ? 'confirmed' : 'not-applied',
                allowRetry: !deactivated,
                resolutionNote: deactivated
                  ? `Confirmed deactivated: ${serverProduct.sku} now has status ${serverProduct.status}.`
                  : `Confirmed NOT deactivated: ${serverProduct.sku} remains ACTIVE.`,
              });
              if (deactivated) {
                if (this._editingProduct()?.id === serverProduct.id) {
                  this._drawerMode.set('closed');
                  this._editingProduct.set(null);
                }
                this.refreshCurrentList();
              }
              return;
            }

            if (ambiguous.kind === 'update' && ambiguous.submittedUpdate) {
              if (String(serverProduct.status).toUpperCase() !== 'ACTIVE') {
                this._editingProduct.set(null);
                this._drawerMode.set('closed');
                this._ambiguousOutcome.set({
                  ...ambiguous,
                  reconciled: true,
                  resolutionStatus: 'inactive-conflict',
                  allowRetry: false,
                  resolutionNote: `Product ${serverProduct.sku} is currently ${serverProduct.status}; edit did not produce an active update and reactivation is unsupported.`,
                });
                this.refreshCurrentList();
                return;
              }

              const matchesSubmitted = doesProductMatchUpdateRequest(
                serverProduct,
                ambiguous.submittedUpdate,
              );
              this._editingProduct.set(serverProduct);
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: true,
                resolutionStatus: matchesSubmitted ? 'confirmed' : 'not-applied',
                allowRetry: !matchesSubmitted,
                resolutionNote: matchesSubmitted
                  ? `Confirmed saved on server: ${serverProduct.sku} reflects all submitted changes.`
                  : `Server holds earlier or differing values for ${serverProduct.sku}; latest snapshot loaded for review before any new save.`,
              });
              this.refreshCurrentList();
            }
          },
          error: (err: unknown) => {
            if (this.isStaleSession(epoch, userId, email)) {
              return;
            }
            this._reconciling.set(false);
            if (this.isAuthFailure(err)) {
              this.wipeUnauthorizedSession(this.extractErrorMessage(err));
              return;
            }
            const isNotFound = err instanceof ApiError && err.status === 404;
            this._ambiguousOutcome.set({
              ...ambiguous,
              reconciled: isNotFound,
              resolutionStatus: isNotFound ? 'not-found' : 'unresolved',
              allowRetry: false,
              resolutionNote: isNotFound
                ? `Product #${ambiguous.productId} returned 404 Not Found.`
                : `Verification could not complete (${this.extractErrorMessage(err)}). Retry status verification before repeating.`,
            });
          },
        });
    } else {
      this._reconciling.set(false);
    }
  }

  dismissAmbiguousOutcome(): void {
    this._ambiguousOutcome.set(null);
    this._mutationError.set(null);
  }

  clearMutationFeedback(): void {
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);
  }

  private buildListObservable(q: AdminProductQuery) {
    const trimmedKeyword = q.q.trim();
    if (trimmedKeyword) {
      return this.catalogApi.searchProducts(trimmedKeyword, q.page, q.size);
    }
    if (
      q.categoryId !== null ||
      (q.brand && q.brand.trim().length > 0) ||
      q.minPrice !== null ||
      q.maxPrice !== null
    ) {
      return this.catalogApi.getFilteredProducts({
        categoryId: q.categoryId,
        brand: q.brand,
        minPrice: q.minPrice,
        maxPrice: q.maxPrice,
        page: q.page,
        size: q.size,
        sortBy: q.sortBy,
        sortDir: q.sortDir,
      });
    }
    return this.catalogApi.getProducts({
      page: q.page,
      size: q.size,
      sortBy: q.sortBy,
      sortDir: q.sortDir,
    });
  }

  private handleMutationError(
    kind: AdminProductMutationKind,
    err: unknown,
    productId: number | null,
    sku: string | null,
    submittedCreate: CreateProductRequest | null,
    submittedUpdate: UpdateProductRequest | null,
  ): void {
    if (this.isAuthFailure(err)) {
      this.wipeUnauthorizedSession(this.extractErrorMessage(err));
      return;
    }

    if (err instanceof ApiError) {
      if (err.fieldErrors) {
        this._fieldErrors.set(err.fieldErrors);
      }

      const isAmbiguous =
        err.isNetworkError || err.status === 0 || err.status === 408 || err.status >= 500;
      if (isAmbiguous) {
        this._ambiguousOutcome.set({
          kind,
          productId,
          sku,
          message:
            'The server response was interrupted or failed unexpectedly (network/timeout/5xx). Because this write may still have committed, verify catalog state before repeating the operation.',
          submittedCreate,
          submittedUpdate,
          reconciled: false,
          resolutionStatus: 'unresolved',
          allowRetry: false,
          resolutionNote: null,
        });
        this._mutationError.set(err.message || 'Ambiguous outcome — verification recommended.');
        return;
      }

      if (err.status === 409 && err.errorCode === 'DUPLICATE_SKU') {
        this._fieldErrors.set({
          ...(err.fieldErrors ?? {}),
          sku: err.message || 'A product with this SKU already exists.',
        });
      }
      this._mutationError.set(err.message);
      return;
    }

    this._ambiguousOutcome.set({
      kind,
      productId,
      sku,
      message:
        'Mutation outcome could not be confirmed due to an unexpected interruption. Verify the catalog listing before trying again.',
      submittedCreate,
      submittedUpdate,
      reconciled: false,
      resolutionStatus: 'unresolved',
      allowRetry: false,
      resolutionNote: null,
    });
    this._mutationError.set('Unexpected interruption while saving product changes.');
  }

  private verifyDispatchIdentity(epoch: number, userId: number, email: string): boolean {
    const current = this.authStore.user();
    return (
      this.isAuthorizedAdminSession() &&
      this.authStore.sessionEpoch() === epoch &&
      current?.userId === userId &&
      (current?.email?.trim().toLowerCase() ?? null) === email
    );
  }

  private isAuthFailure(err: unknown): boolean {
    return err instanceof ApiError && (err.status === 401 || err.status === 403);
  }

  private extractErrorMessage(err: unknown): string {
    if (err instanceof ApiError) {
      return err.message;
    }
    if (err instanceof Error && err.message) {
      return err.message;
    }
    return 'Unable to reach Catalog Service right now.';
  }

  private isAuthorizedAdminSession(): boolean {
    return (
      this.authStore.isAuthenticated() &&
      this.authStore.isAdmin() &&
      this.authStore.getValidToken() !== null
    );
  }

  private isStaleSession(epoch: number, userId: number, email?: string | null): boolean {
    const currentEmail = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
    return (
      this.destroyed ||
      !this.isAuthorizedAdminSession() ||
      this.authStore.sessionEpoch() !== epoch ||
      this.authStore.user()?.userId !== userId ||
      (email !== undefined && currentEmail !== email)
    );
  }

  private isStaleRead(epoch: number, userId: number, rev: number): boolean {
    return this.isStaleSession(epoch, userId) || rev !== this.readRevision;
  }

  private isStaleMutation(
    epoch: number,
    userId: number,
    mutRev: number,
    email?: string | null,
  ): boolean {
    return this.isStaleSession(epoch, userId, email) || mutRev !== this.mutationRevision;
  }

  private syncSessionBoundary(): void {
    const authenticated = this.authStore.isAuthenticated();
    const isAdmin = this.authStore.isAdmin();
    const epoch = this.authStore.sessionEpoch();
    const user = this.authStore.user();
    const userId = user?.userId ?? null;
    const email = user?.email?.trim().toLowerCase() ?? null;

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
  }

  private wipeUnauthorizedSession(message: string): void {
    this.resetSessionState('unauthorized');
    this._listError.set(message);
  }

  private resetSessionState(targetStatus: AdminProductListStatus): void {
    this.readRevision += 1;
    this.mutationRevision += 1;
    this.cancelReads$.next();
    this.cancelMutations$.next();
    this.clearAllState(targetStatus);
  }

  private clearAllState(targetStatus: AdminProductListStatus): void {
    this._listStatus.set(targetStatus);
    this._listError.set(null);
    this._items.set([]);
    this._totalElements.set(0);
    this._totalPages.set(0);
    this._lastListSyncAt.set(null);
    this._outOfRangePage.set(null);
    this._categories.set([]);
    this._categoriesLoaded.set(false);
    this._categoriesError.set(null);
    this._drawerMode.set('closed');
    this._loadingEditTarget.set(false);
    this._editingProduct.set(null);
    this._mutatingAction.set(null);
    this._mutationError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);
    this._reconciling.set(false);
  }
}
