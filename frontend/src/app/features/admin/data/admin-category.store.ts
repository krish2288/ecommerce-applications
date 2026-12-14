import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { catchError, Observable, of, Subject, switchMap, takeUntil } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  CatalogApiService,
  CategoryMutationRequest,
} from '../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../catalog/data/category.model';
import { CategoryStore } from '../../catalog/data/category.store';
import {
  AdminCategoryAmbiguousState,
  AdminCategoryConflictState,
  AdminCategoryDrawerMode,
  AdminCategoryMutationKind,
} from './admin-category.model';
import {
  detectCategorySnapshotConflict,
  doesCategoryCollideIgnoreCase,
  doesCategoryMatchMutationRequest,
  isValidCategoryDto,
} from './admin-category.utils';

export type AdminCategoryListStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'malformed'
  | 'unauthorized';

/**
 * Route-scoped Signal store for `/admin/categories` coordinating active category reads,
 * authoritative pre-edit/pre-deactivate lookups, best-effort conflict detection, strict ambiguous
 * reconciliation, sessionEpoch/identity isolation, and shared storefront CategoryStore syncing.
 */
@Injectable()
export class AdminCategoryStore {
  private readonly authStore = inject(AuthStore);
  private readonly catalogApi = inject(CatalogApiService);
  private readonly storefrontCategoryStore = inject(CategoryStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelReads$ = new Subject<void>();
  private readonly cancelMutations$ = new Subject<void>();

  private readonly _listStatus = signal<AdminCategoryListStatus>('idle');
  private readonly _listError = signal<string | null>(null);
  private readonly _categories = signal<readonly CategoryDto[]>([]);
  private readonly _lastListSyncAt = signal<string | null>(null);

  private readonly _drawerMode = signal<AdminCategoryDrawerMode>('closed');
  private readonly _loadingEditTarget = signal(false);
  private readonly _editingCategory = signal<CategoryDto | null>(null);

  private readonly _mutatingAction = signal<AdminCategoryMutationKind | null>(null);
  private readonly _mutationError = signal<string | null>(null);
  private readonly _inUseError = signal<string | null>(null);
  private readonly _fieldErrors = signal<Readonly<Record<string, string>> | null>(null);
  private readonly _conflictState = signal<AdminCategoryConflictState | null>(null);
  private readonly _ambiguousOutcome = signal<AdminCategoryAmbiguousState | null>(null);
  private readonly _reconciling = signal(false);

  private readRevision = 0;
  private mutationRevision = 0;
  private lastEpoch: number | null = this.authStore.sessionEpoch();
  private lastUserId: number | null = this.authStore.user()?.userId ?? null;
  private lastEmail: string | null = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
  private destroyed = false;

  readonly listStatus = this._listStatus.asReadonly();
  readonly listError = this._listError.asReadonly();
  readonly categories = this._categories.asReadonly();
  readonly lastListSyncAt = this._lastListSyncAt.asReadonly();

  readonly drawerMode = this._drawerMode.asReadonly();
  readonly loadingEditTarget = this._loadingEditTarget.asReadonly();
  readonly editingCategory = this._editingCategory.asReadonly();

  readonly mutatingAction = this._mutatingAction.asReadonly();
  readonly isMutating = computed(() => this._mutatingAction() !== null);
  readonly mutationError = this._mutationError.asReadonly();
  readonly inUseError = this._inUseError.asReadonly();
  readonly fieldErrors = this._fieldErrors.asReadonly();
  readonly conflictState = this._conflictState.asReadonly();
  readonly ambiguousOutcome = this._ambiguousOutcome.asReadonly();
  readonly reconciling = this._reconciling.asReadonly();
  readonly isLoading = computed(() => this._listStatus() === 'loading');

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
      this.cancelReads$.next();
      this.cancelReads$.complete();
      this.cancelMutations$.next();
      this.cancelMutations$.complete();
      this.clearAllState('idle');
    });
  }

  loadCategories(syncStorefront = false): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    const email = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
    if (userId === null || !email) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this.readRevision += 1;
    const rev = this.readRevision;
    this.cancelReads$.next();
    this._listStatus.set('loading');
    this._listError.set(null);

    this.catalogApi
      .getCategories()
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (raw) => {
          if (this.isStaleRead(epoch, userId, rev, email)) {
            return;
          }
          if (!Array.isArray(raw) || raw.some((item) => !isValidCategoryDto(item))) {
            this._categories.set([]);
            this._listStatus.set('malformed');
            this._listError.set('Catalog Service returned an invalid category list envelope.');
            return;
          }

          const activeOnly = raw.filter(
            (cat) => String(cat.status).toUpperCase() === 'ACTIVE',
          );
          this._categories.set(activeOnly);
          this._listStatus.set('loaded');
          this._listError.set(null);
          this._lastListSyncAt.set(new Date().toISOString());

          if (syncStorefront) {
            this.storefrontCategoryStore.syncLoadedCategories(activeOnly);
          }
        },
        error: (err: unknown) => {
          if (this.isStaleRead(epoch, userId, rev, email)) {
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

  openCreateDrawer(): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    this.clearMutationFeedback();
    this._editingCategory.set(null);
    this._loadingEditTarget.set(false);
    this._drawerMode.set('create');
  }

  openEditDrawer(categoryId: number): void {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }
    if (!Number.isSafeInteger(categoryId) || categoryId < 1) {
      this._mutationError.set('Invalid category identifier.');
      return;
    }
    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    const email = this.authStore.user()?.email?.trim().toLowerCase() ?? null;
    if (userId === null || !email) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return;
    }

    this.clearMutationFeedback();
    this._editingCategory.set(null);
    this._loadingEditTarget.set(true);
    this._drawerMode.set('edit');

    this.catalogApi
      .getCategoryById(categoryId)
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (category) => {
          if (this.isStaleSession(epoch, userId, email)) {
            return;
          }
          this._loadingEditTarget.set(false);
          if (!isValidCategoryDto(category)) {
            this._mutationError.set('Loaded category details were malformed.');
            this._drawerMode.set('closed');
            return;
          }
          if (String(category.status).toUpperCase() !== 'ACTIVE') {
            this._mutationError.set(
              `Category "${category.name}" is ${category.status}. Editing or reactivating inactive categories is unsupported.`,
            );
            this._drawerMode.set('closed');
            this.loadCategories(true);
            return;
          }
          this._editingCategory.set(category);
        },
        error: (err: unknown) => {
          if (this.isStaleSession(epoch, userId, email)) {
            return;
          }
          this._loadingEditTarget.set(false);
          if (this.isAuthFailure(err)) {
            this.wipeUnauthorizedSession(this.extractErrorMessage(err));
            return;
          }
          this._drawerMode.set('closed');
          this._mutationError.set(this.extractErrorMessage(err));
          this.loadCategories(true);
        },
      });
  }

  adoptConflictLatestCategory(latest: CategoryDto): void {
    this._editingCategory.set(latest);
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
    this._editingCategory.set(null);
    this.clearMutationFeedback();
  }

  fetchAuthoritativeTarget(categoryId: number): Observable<CategoryDto | null> {
    this.syncSessionBoundary();
    if (!this.isAuthorizedAdminSession() || !Number.isSafeInteger(categoryId) || categoryId < 1) {
      return of(null);
    }
    return this.catalogApi.getCategoryById(categoryId).pipe(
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

  createCategory(
    request: CategoryMutationRequest,
    onSuccess?: (created: CategoryDto) => void,
  ): boolean {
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

    const normalizedName = request.name.trim();
    const pendingAmbiguous = this._ambiguousOutcome();
    if (
      pendingAmbiguous &&
      pendingAmbiguous.kind === 'create' &&
      !pendingAmbiguous.allowRetry &&
      pendingAmbiguous.name?.toLowerCase() === normalizedName.toLowerCase()
    ) {
      this._mutationError.set(
        `Creation outcome for "${normalizedName}" is unverified (${pendingAmbiguous.resolutionStatus}). Verify catalog state or dismiss the warning before repeating.`,
      );
      return false;
    }

    const payload: CategoryMutationRequest = {
      name: normalizedName,
      ...(request.description !== undefined
        ? { description: request.description === null ? null : request.description.trim() || null }
        : {}),
    };

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('create');
    this._mutationError.set(null);
    this._inUseError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);

    if (!this.verifyDispatchIdentity(epoch, userId, email)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    this.catalogApi
      .createCategory(payload)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: (created) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          this._drawerMode.set('closed');
          this._editingCategory.set(null);
          this.loadCategories(true);
          onSuccess?.(created);
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          this.handleMutationError('create', err, null, normalizedName, payload);
        },
      });
    return true;
  }

  updateCategory(
    categoryId: number,
    request: CategoryMutationRequest,
    baseline: CategoryDto,
    onSuccess?: (updated: CategoryDto) => void,
  ): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    if (!Number.isSafeInteger(categoryId) || categoryId < 1) {
      this._mutationError.set('Invalid category identifier.');
      return false;
    }
    if (!this.isAuthorizedAdminSession()) {
      this.wipeUnauthorizedSession('Administrator authorization is required.');
      return false;
    }
    if (String(baseline.status).toUpperCase() !== 'ACTIVE') {
      this._mutationError.set(
        `Category "${baseline.name}" is ${baseline.status}; catalog reactivation is unsupported.`,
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

    // Preserve omitted optional description (`undefined`) instead of silently clearing it.
    const sanitizedPayload: CategoryMutationRequest = {
      name: request.name.trim(),
      ...(request.description !== undefined
        ? { description: request.description === null ? null : request.description.trim() }
        : {}),
    };

    this.mutationRevision += 1;
    const mutRev = this.mutationRevision;
    this._mutatingAction.set('update');
    this._mutationError.set(null);
    this._inUseError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);

    if (!this.verifyDispatchIdentity(epoch, userId, email)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    let putDispatched = false;

    // Best-effort pre-PUT freshness check (not atomic optimistic locking).
    this.catalogApi
      .getCategoryById(categoryId)
      .pipe(
        switchMap((latest) => {
          if (
            this.isStaleMutation(epoch, userId, mutRev, email) ||
            !this.verifyDispatchIdentity(epoch, userId, email)
          ) {
            return of(null);
          }
          if (!isValidCategoryDto(latest)) {
            throw new Error('Server returned malformed category details during pre-update check.');
          }
          if (String(latest.status).toUpperCase() !== 'ACTIVE') {
            this._conflictState.set({
              categoryId,
              latestCategory: latest,
              message: `Category "${latest.name}" is no longer ACTIVE (${latest.status}). Edit save aborted to prevent updating or reactivating an inactive record.`,
            });
            this.loadCategories(true);
            return of(null);
          }
          if (detectCategorySnapshotConflict(baseline, latest)) {
            this._conflictState.set({
              categoryId,
              latestCategory: latest,
              message:
                'Best-effort server comparison detected newer category values after you opened it (not atomic locking). Review the latest values before saving.',
            });
            return of(null);
          }
          putDispatched = true;
          return this.catalogApi.updateCategory(categoryId, sanitizedPayload);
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
          this._editingCategory.set(null);
          this.loadCategories(true);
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
          this.handleMutationError('update', err, categoryId, baseline.name, sanitizedPayload);
        },
      });
    return true;
  }

  deactivateCategory(category: CategoryDto, onSuccess?: () => void): boolean {
    this.syncSessionBoundary();
    if (this._mutatingAction() !== null) {
      return false;
    }
    if (!Number.isSafeInteger(category.id) || category.id < 1) {
      this._mutationError.set('Invalid category identifier.');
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
    this._inUseError.set(null);
    this._fieldErrors.set(null);
    this._ambiguousOutcome.set(null);

    if (!this.verifyDispatchIdentity(epoch, userId, email)) {
      this._mutatingAction.set(null);
      this.wipeUnauthorizedSession('Administrator session changed before mutation dispatch.');
      return false;
    }

    this.catalogApi
      .deactivateCategory(category.id)
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: () => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          if (this._editingCategory()?.id === category.id) {
            this._drawerMode.set('closed');
            this._editingCategory.set(null);
          }
          this.loadCategories(true);
          onSuccess?.();
        },
        error: (err: unknown) => {
          if (this.isStaleMutation(epoch, userId, mutRev, email)) {
            return;
          }
          this._mutatingAction.set(null);
          this.handleMutationError('deactivate', err, category.id, category.name, null);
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

    if (ambiguous.kind === 'create' && ambiguous.submittedRequest) {
      const submitted = ambiguous.submittedRequest;
      this.catalogApi
        .getCategories()
        .pipe(takeUntil(this.cancelReads$))
        .subscribe({
          next: (raw) => {
            if (this.isStaleSession(epoch, userId, email)) {
              return;
            }
            this._reconciling.set(false);
            if (!Array.isArray(raw) || raw.some((item) => !isValidCategoryDto(item))) {
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: false,
                resolutionStatus: 'unresolved',
                allowRetry: false,
                resolutionNote:
                  'Active categories could not be verified cleanly due to malformed response data. Refresh before repeating.',
              });
              return;
            }

            const activeList = raw.filter(
              (c) => String(c.status).toUpperCase() === 'ACTIVE',
            );
            const collisions = activeList.filter((item) =>
              doesCategoryCollideIgnoreCase(item, submitted.name),
            );
            const exactMatch = collisions.find((item) =>
              doesCategoryMatchMutationRequest(item, submitted),
            );

            if (exactMatch) {
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: true,
                resolutionStatus: 'confirmed',
                allowRetry: false,
                categoryId: exactMatch.id,
                resolutionNote: `Confirmed created in catalog: "${exactMatch.name}" (ID #${exactMatch.id}) matching submitted fields.`,
              });
              this._drawerMode.set('closed');
              this._editingCategory.set(null);
              this.loadCategories(true);
            } else if (collisions.length > 0) {
              const other = collisions[0];
              this._fieldErrors.set({
                ...(this._fieldErrors() ?? {}),
                name: `Active category "${other.name}" (#${other.id}) already uses this name with different details.`,
              });
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: true,
                resolutionStatus: 'name-mismatch',
                allowRetry: false,
                categoryId: other.id,
                resolutionNote: `Found existing ACTIVE category #${other.id} ("${other.name}") whose details differ from your submission. Creation of your exact payload is NOT confirmed.`,
              });
            } else {
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: false,
                resolutionStatus: 'unresolved',
                allowRetry: false,
                resolutionNote: `Unresolved: "${submitted.name}" is absent from GET /api/categories (ACTIVE-only listing). Because an INACTIVE collision or delayed commit cannot be ruled out from active lists alone, blind resubmit remains blocked until dismissed or renamed.`,
              });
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
            this._ambiguousOutcome.set({
              ...ambiguous,
              reconciled: false,
              resolutionStatus: 'unresolved',
              allowRetry: false,
              resolutionNote: `Verification lookup failed (${this.extractErrorMessage(err)}). Retry status verification before repeating creation.`,
            });
          },
        });
      return;
    }

    if (ambiguous.categoryId && ambiguous.categoryId > 0) {
      this.catalogApi
        .getCategoryById(ambiguous.categoryId)
        .pipe(takeUntil(this.cancelReads$))
        .subscribe({
          next: (serverCategory) => {
            if (this.isStaleSession(epoch, userId, email)) {
              return;
            }
            this._reconciling.set(false);
            if (!isValidCategoryDto(serverCategory)) {
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: false,
                resolutionStatus: 'unresolved',
                allowRetry: false,
                resolutionNote:
                  'Verification returned malformed category details. Refresh listing manually.',
              });
              return;
            }

            if (ambiguous.kind === 'deactivate') {
              // Strictly verify authoritative status === INACTIVE rather than inferring from active list absence.
              const deactivated = String(serverCategory.status).toUpperCase() === 'INACTIVE';
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: true,
                resolutionStatus: deactivated ? 'confirmed' : 'not-applied',
                allowRetry: !deactivated,
                resolutionNote: deactivated
                  ? `Confirmed deactivated: "${serverCategory.name}" now has authoritative status ${serverCategory.status}.`
                  : `Confirmed NOT deactivated: "${serverCategory.name}" remains ${serverCategory.status} (may still have active products or did not commit).`,
              });
              if (deactivated) {
                if (this._editingCategory()?.id === serverCategory.id) {
                  this._drawerMode.set('closed');
                  this._editingCategory.set(null);
                }
                this.loadCategories(true);
              }
              return;
            }

            if (ambiguous.kind === 'update' && ambiguous.submittedRequest) {
              if (String(serverCategory.status).toUpperCase() !== 'ACTIVE') {
                this._editingCategory.set(null);
                this._drawerMode.set('closed');
                this._ambiguousOutcome.set({
                  ...ambiguous,
                  reconciled: true,
                  resolutionStatus: 'inactive-conflict',
                  allowRetry: false,
                  resolutionNote: `Category "${serverCategory.name}" is currently ${serverCategory.status}; edit did not produce an active update and reactivation is unsupported.`,
                });
                this.loadCategories(true);
                return;
              }

              const matchesSubmitted = doesCategoryMatchMutationRequest(
                serverCategory,
                ambiguous.submittedRequest,
              );
              this._editingCategory.set(serverCategory);
              this._ambiguousOutcome.set({
                ...ambiguous,
                reconciled: true,
                resolutionStatus: matchesSubmitted ? 'confirmed' : 'not-applied',
                allowRetry: !matchesSubmitted,
                resolutionNote: matchesSubmitted
                  ? `Confirmed saved on server: "${serverCategory.name}" reflects your submitted changes.`
                  : `Server holds earlier or differing values for "${serverCategory.name}"; loaded current snapshot for review before resubmitting.`,
              });
              this.loadCategories(true);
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
                ? `Category #${ambiguous.categoryId} returned 404 Not Found.`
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

  dismissInUseError(): void {
    this._inUseError.set(null);
  }

  clearMutationFeedback(): void {
    this._mutationError.set(null);
    this._inUseError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);
  }

  private handleMutationError(
    kind: AdminCategoryMutationKind,
    err: unknown,
    categoryId: number | null,
    name: string | null,
    submittedRequest: CategoryMutationRequest | null,
  ): void {
    if (this.isAuthFailure(err)) {
      this.wipeUnauthorizedSession(this.extractErrorMessage(err));
      return;
    }

    if (err instanceof ApiError) {
      if (err.fieldErrors) {
        this._fieldErrors.set(err.fieldErrors);
      }

      if (kind === 'deactivate' && err.status === 400 && err.errorCode === 'CATEGORY_IN_USE') {
        const rawMsg =
          err.message ||
          'Cannot deactivate category while active products still reference it.';
        const punctuated = rawMsg.endsWith('.') ? rawMsg : `${rawMsg}.`;
        this._inUseError.set(
          `${punctuated} Reassign or deactivate active products in Product Management before deactivating "${name ?? 'this category'}".`,
        );
        this._mutationError.set(punctuated);
        return;
      }

      const isAmbiguous =
        err.isNetworkError || err.status === 0 || err.status === 408 || err.status >= 500;
      if (isAmbiguous) {
        this._ambiguousOutcome.set({
          kind,
          categoryId,
          name,
          message:
            'The server response was interrupted or failed unexpectedly (network/timeout/5xx). Because this write may still have committed, verify category state before repeating.',
          submittedRequest,
          reconciled: false,
          resolutionStatus: 'unresolved',
          allowRetry: false,
          resolutionNote: null,
        });
        this._mutationError.set(err.message || 'Ambiguous outcome — verification recommended.');
        return;
      }

      if (err.status === 409 && err.errorCode === 'DUPLICATE_CATEGORY') {
        this._fieldErrors.set({
          ...(err.fieldErrors ?? {}),
          name: err.message || 'Category with this name already exists.',
        });
      }
      this._mutationError.set(err.message);
      return;
    }

    this._ambiguousOutcome.set({
      kind,
      categoryId,
      name,
      message:
        'Mutation outcome could not be confirmed due to an unexpected interruption. Verify the catalog listing before trying again.',
      submittedRequest,
      reconciled: false,
      resolutionStatus: 'unresolved',
      allowRetry: false,
      resolutionNote: null,
    });
    this._mutationError.set('Unexpected interruption while saving category changes.');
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

  private isStaleRead(epoch: number, userId: number, rev: number, email?: string | null): boolean {
    return this.isStaleSession(epoch, userId, email) || rev !== this.readRevision;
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

  private resetSessionState(targetStatus: AdminCategoryListStatus): void {
    this.readRevision += 1;
    this.mutationRevision += 1;
    this.cancelReads$.next();
    this.cancelMutations$.next();
    this.clearAllState(targetStatus);
  }

  private clearAllState(targetStatus: AdminCategoryListStatus): void {
    this._listStatus.set(targetStatus);
    this._listError.set(null);
    this._categories.set([]);
    this._lastListSyncAt.set(null);
    this._drawerMode.set('closed');
    this._loadingEditTarget.set(false);
    this._editingCategory.set(null);
    this._mutatingAction.set(null);
    this._mutationError.set(null);
    this._inUseError.set(null);
    this._fieldErrors.set(null);
    this._conflictState.set(null);
    this._ambiguousOutcome.set(null);
    this._reconciling.set(false);
  }
}
