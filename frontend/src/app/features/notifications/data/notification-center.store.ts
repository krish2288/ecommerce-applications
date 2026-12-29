import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, forkJoin, map, of, Subject, switchMap, takeUntil } from 'rxjs';
import { parsePositiveId } from '../../../core/utils/positive-id';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationApiService } from './notification-api.service';
import { NotificationIndicatorStore } from './notification-indicator.store';
import {
  NotificationCenterLoadState,
  NotificationDto,
  NotificationPageQuery,
} from './notification.model';
import {
  hasUniqueNotifications,
  isValidCustomerNotification,
  parseStrictUnreadCount,
} from './notification.utils';

type UnreadFetchOutcome =
  | { readonly state: 'authoritative'; readonly count: number }
  | { readonly state: 'malformed' }
  | { readonly state: 'error'; readonly status: number | null };

interface NotificationCenterLoadRequest {
  readonly query: NotificationPageQuery;
  readonly revision: number;
  readonly mutationVersionAtStart: number;
  readonly epoch: number;
  readonly userId: number;
  readonly isRefresh: boolean;
}

interface NotificationCenterLoadResponse {
  readonly request: NotificationCenterLoadRequest;
  readonly ok: boolean;
  readonly items: readonly NotificationDto[];
  readonly pageNumber: number;
  readonly pageSize: number;
  readonly totalElements: number;
  readonly totalPages: number;
  readonly unreadOutcome: UnreadFetchOutcome;
  readonly recoveredQuery: NotificationPageQuery | null;
  readonly errorStatus: number | null;
  readonly errorMessage: string | null;
}

/**
 * Route-scoped read and mark-read Signal store for `/account/notifications`.
 * Coordinates server pagination, type/unread filtering, out-of-range page recovery,
 * strict ownership/type validation, duplicate-mutation locks, concurrent refresh/read
 * reconciliation, and live synchronization with `NotificationIndicatorStore`.
 */
@Injectable()
export class NotificationCenterStore {
  private readonly authStore = inject(AuthStore);
  private readonly notificationApi = inject(NotificationApiService);
  private readonly indicatorStore = inject(NotificationIndicatorStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly loadRequests$ = new Subject<NotificationCenterLoadRequest>();
  private readonly cancelMutations$ = new Subject<void>();

  private readonly _query = signal<NotificationPageQuery>({
    page: 0,
    size: 20,
    type: null,
    unreadOnly: false,
  });
  private readonly _loadState = signal<NotificationCenterLoadState>('idle');
  private readonly _refreshing = signal(false);
  private readonly _items = signal<readonly NotificationDto[]>([]);
  private readonly _totalElements = signal(0);
  private readonly _totalPages = signal(0);
  private readonly _errorStatus = signal<number | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _mutationError = signal<string | null>(null);
  private readonly _recoveredQuery = signal<NotificationPageQuery | null>(null);

  private revision = 0;
  private destroyed = false;
  private lastHandledSyncRevision = 0;
  private lastSyncedEpoch: number | null = this.authStore.sessionEpoch();
  private lastSyncedUserId: number | null = this.authStore.user()?.userId ?? null;

  readonly query = this._query.asReadonly();
  readonly loadState = this._loadState.asReadonly();
  readonly refreshing = this._refreshing.asReadonly();
  readonly items = this._items.asReadonly();
  readonly totalElements = this._totalElements.asReadonly();
  readonly totalPages = this._totalPages.asReadonly();
  readonly errorStatus = this._errorStatus.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();
  readonly mutationError = this._mutationError.asReadonly();
  readonly pendingReadIds = this.indicatorStore.pendingReadIds;
  readonly markingAll = this.indicatorStore.markingAll;
  readonly recoveredQuery = this._recoveredQuery.asReadonly();

  readonly unreadCount = this.indicatorStore.unreadCount;
  readonly unreadCountState = this.indicatorStore.unreadCountState;
  readonly hasUnread = computed(() => {
    if (this.indicatorStore.unreadCountState() === 'authoritative') {
      return (this.indicatorStore.unreadCount() ?? 0) > 0;
    }
    return this._items().some((item) => !item.readStatus);
  });

  constructor() {
    this.lastHandledSyncRevision = this.indicatorStore.syncRevision();

    this.loadRequests$
      .pipe(
        switchMap((req) =>
          forkJoin({
            page: this.notificationApi.getNotifications(req.query),
            unread: this.notificationApi.getUnreadCount().pipe(
              map((dto): UnreadFetchOutcome => {
                const parsed = parseStrictUnreadCount(dto);
                return parsed === null
                  ? { state: 'malformed' }
                  : { state: 'authoritative', count: parsed };
              }),
              catchError((err: unknown) =>
                of<UnreadFetchOutcome>({
                  state: 'error',
                  status: err instanceof ApiError ? err.status || null : null,
                }),
              ),
            ),
          }).pipe(
            map(({ page, unread }): NotificationCenterLoadResponse => {
              if (!page || !Array.isArray(page.content)) {
                return {
                  request: req,
                  ok: false,
                  items: [],
                  pageNumber: req.query.page,
                  pageSize: req.query.size,
                  totalElements: 0,
                  totalPages: 0,
                  unreadOutcome: unread,
                  recoveredQuery: null,
                  errorStatus: null,
                  errorMessage: 'Notifications response returned an unexpected structure.',
                };
              }

              if (page.content.length > req.query.size) {
                return {
                  request: req,
                  ok: false,
                  items: [],
                  pageNumber: req.query.page,
                  pageSize: req.query.size,
                  totalElements: 0,
                  totalPages: 0,
                  unreadOutcome: unread,
                  recoveredQuery: null,
                  errorStatus: null,
                  errorMessage: 'Notification page exceeded the requested page size.',
                };
              }

              const validItems: NotificationDto[] = [];
              for (const entry of page.content) {
                const candidate = entry as Partial<NotificationDto> | null | undefined;
                if (
                  candidate &&
                  typeof candidate === 'object' &&
                  typeof candidate.customerId === 'number' &&
                  candidate.customerId !== req.userId
                ) {
                  return {
                    request: req,
                    ok: false,
                    items: [],
                    pageNumber: req.query.page,
                    pageSize: req.query.size,
                    totalElements: 0,
                    totalPages: 0,
                    unreadOutcome: unread,
                    recoveredQuery: null,
                    errorStatus: 403,
                    errorMessage: 'You are not authorized to access these notification records.',
                  };
                }
                if (!isValidCustomerNotification(entry, req.userId)) {
                  return {
                    request: req,
                    ok: false,
                    items: [],
                    pageNumber: req.query.page,
                    pageSize: req.query.size,
                    totalElements: 0,
                    totalPages: 0,
                    unreadOutcome: unread,
                    recoveredQuery: null,
                    errorStatus: null,
                    errorMessage:
                      'One or more notification records failed ownership or contract validation.',
                  };
                }
                validItems.push(entry);
              }

              if (!hasUniqueNotifications(validItems)) {
                return {
                  request: req,
                  ok: false,
                  items: [],
                  pageNumber: req.query.page,
                  pageSize: req.query.size,
                  totalElements: 0,
                  totalPages: 0,
                  unreadOutcome: unread,
                  recoveredQuery: null,
                  errorStatus: null,
                  errorMessage: 'Duplicate notification identifiers were returned.',
                };
              }

              const rawTotalElements = page.totalElements ?? 0;
              const rawTotalPages = page.totalPages ?? 0;
              if (
                typeof rawTotalElements !== 'number' ||
                !Number.isSafeInteger(rawTotalElements) ||
                rawTotalElements < 0 ||
                typeof rawTotalPages !== 'number' ||
                !Number.isSafeInteger(rawTotalPages) ||
                rawTotalPages < 0 ||
                rawTotalElements < validItems.length
              ) {
                return {
                  request: req,
                  ok: false,
                  items: [],
                  pageNumber: req.query.page,
                  pageSize: req.query.size,
                  totalElements: 0,
                  totalPages: 0,
                  unreadOutcome: unread,
                  recoveredQuery: null,
                  errorStatus: null,
                  errorMessage: 'Notification pagination totals were inconsistent.',
                };
              }

              const safeTotalElements = rawTotalElements;
              const safeTotalPages = rawTotalPages;
              const safePageNumber =
                typeof page.number === 'number' && Number.isSafeInteger(page.number) && page.number >= 0
                  ? page.number
                  : req.query.page;
              const safePageSize =
                typeof page.size === 'number' && Number.isSafeInteger(page.size) && page.size >= 1
                  ? page.size
                  : req.query.size;

              if (req.query.page > 0 && validItems.length === 0) {
                const clampedPage = safeTotalPages > 0 ? safeTotalPages - 1 : 0;
                return {
                  request: req,
                  ok: true,
                  items: [],
                  pageNumber: clampedPage,
                  pageSize: req.query.size,
                  totalElements: safeTotalElements,
                  totalPages: safeTotalPages,
                  unreadOutcome: unread,
                  recoveredQuery: { ...req.query, page: clampedPage },
                  errorStatus: null,
                  errorMessage: null,
                };
              }

              return {
                request: req,
                ok: true,
                items: validItems,
                pageNumber: safePageNumber,
                pageSize: safePageSize,
                totalElements: safeTotalElements,
                totalPages: safeTotalPages,
                unreadOutcome: unread,
                recoveredQuery: null,
                errorStatus: null,
                errorMessage: null,
              };
            }),
            catchError((err: unknown) => {
              const status = err instanceof ApiError ? err.status || null : null;
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to load notifications right now.';
              return of<NotificationCenterLoadResponse>({
                request: req,
                ok: false,
                items: [],
                pageNumber: req.query.page,
                pageSize: req.query.size,
                totalElements: 0,
                totalPages: 0,
                unreadOutcome: { state: 'error', status },
                recoveredQuery: null,
                errorStatus: status,
                errorMessage: message,
              });
            }),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((res) => {
        if (this.isStaleRequest(res.request)) {
          return;
        }
        this._refreshing.set(false);

        if (!res.ok) {
          if (res.errorStatus === 403 || !res.request.isRefresh || this._items().length === 0) {
            this._items.set([]);
            this._totalElements.set(0);
            this._totalPages.set(0);
            this._errorStatus.set(res.errorStatus);
            this._errorMessage.set(res.errorMessage);
            this._loadState.set('error');
          } else {
            this._mutationError.set(
              res.errorMessage ?? 'Unable to refresh notifications right now.',
            );
            this._loadState.set('loaded');
          }
          return;
        }

        // Preserve consistency if a read mutation happened on either surface during fetch.
        if (
          res.request.mutationVersionAtStart !== this.indicatorStore.currentMutationVersion() ||
          this.indicatorStore.hasActiveReadMutations()
        ) {
          if (!this.indicatorStore.hasActiveReadMutations()) {
            this.refresh();
          }
          return;
        }

        if (res.recoveredQuery) {
          this._recoveredQuery.set(res.recoveredQuery);
          return;
        }

        this._recoveredQuery.set(null);
        this._items.set(res.items);
        this._totalElements.set(res.totalElements);
        this._totalPages.set(res.totalPages);
        this._errorStatus.set(null);
        this._errorMessage.set(null);
        this._loadState.set('loaded');

        if (res.unreadOutcome.state === 'authoritative') {
          this.indicatorStore.reconcileUnreadCount(
            res.unreadOutcome.count,
            res.request.epoch,
            res.request.userId,
          );
        } else if (
          res.unreadOutcome.state === 'malformed' ||
          res.unreadOutcome.status === 401 ||
          res.unreadOutcome.status === 403
        ) {
          this.indicatorStore.markUnreadCountUnavailable(
            res.request.epoch,
            res.request.userId,
            res.unreadOutcome.state === 'malformed'
              ? 'Unread notification count returned an unexpected format.'
              : 'Notification unread status access was denied.',
          );
        } else {
          this.indicatorStore.markUnreadCountStaleOrUnavailable(
            res.request.epoch,
            res.request.userId,
            'Unable to verify current unread notification count.',
          );
        }
      });

    // React when header dropdown completes a read mutation while Notification Center is open.
    effect(() => {
      const syncRev = this.indicatorStore.syncRevision();
      const recent = this.indicatorStore.recentNotifications();
      const authenticated = this.authStore.isAuthenticated();

      untracked(() => {
        if (!authenticated || syncRev === this.lastHandledSyncRevision) {
          return;
        }
        this.lastHandledSyncRevision = syncRev;
        if (this._items().length === 0) {
          return;
        }
        if (this._query().unreadOnly) {
          this.refresh();
          return;
        }
        if (
          this.indicatorStore.unreadCountState() === 'authoritative' &&
          this.indicatorStore.unreadCount() === 0
        ) {
          const nowIso = new Date().toISOString();
          this._items.update((list) =>
            list.map((item) =>
              item.readStatus ? item : { ...item, readStatus: true, readAt: item.readAt ?? nowIso },
            ),
          );
          return;
        }
        const recentById = new Map(recent.map((r) => [r.id, r]));
        this._items.update((list) =>
          list.map((item) => {
            const match = recentById.get(item.id);
            return match && match.readStatus && !item.readStatus ? match : item;
          }),
        );
      });
    });

    // Clear all private notification records immediately on logout or account switch.
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || userId === null) {
          this.resetForSessionBoundary();
          return;
        }
        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          this.resetForSessionBoundary();
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.revision += 1;
      this.cancelPendingMutations();
      this.loadRequests$.complete();
      this._items.set([]);
    });
  }

  loadNotifications(query: NotificationPageQuery): void {
    this.syncSessionBoundary();
    const userId = this.authStore.user()?.userId ?? null;
    this.revision += 1;
    this._query.set(query);
    this._recoveredQuery.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._mutationError.set(null);

    if (!this.authStore.isAuthenticated() || userId === null) {
      this._items.set([]);
      this._loadState.set('error');
      this._errorStatus.set(401);
      this._errorMessage.set('Sign in with your customer account to view notifications.');
      return;
    }

    this._refreshing.set(false);
    this._loadState.set('loading');
    this.loadRequests$.next({
      query,
      revision: this.revision,
      mutationVersionAtStart: this.indicatorStore.currentMutationVersion(),
      epoch: this.authStore.sessionEpoch(),
      userId,
      isRefresh: false,
    });
  }

  refresh(): void {
    this.syncSessionBoundary();
    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      return;
    }
    this.revision += 1;
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._mutationError.set(null);
    if (this._items().length > 0) {
      this._refreshing.set(true);
    } else {
      this._loadState.set('loading');
    }
    this.loadRequests$.next({
      query: this._query(),
      revision: this.revision,
      mutationVersionAtStart: this.indicatorStore.currentMutationVersion(),
      epoch: this.authStore.sessionEpoch(),
      userId,
      isRefresh: true,
    });
  }

  markAsRead(notificationId: number): void {
    this.syncSessionBoundary();
    const safeId = parsePositiveId(notificationId);
    if (safeId === null) {
      return;
    }
    const current = this._items().find((n) => n.id === safeId);
    if (!current || current.readStatus) {
      return;
    }

    this._mutationError.set(null);
    this.indicatorStore.executeMarkAsRead(safeId, {
      wasUnreadHint: !current.readStatus,
      useIndicatorMutationError: false,
      onSuccess: (updated) => {
        if (this.destroyed) {
          return;
        }
        this.lastHandledSyncRevision = this.indicatorStore.syncRevision();
        if (this._query().unreadOnly) {
          this.refresh();
          return;
        }
        this._items.update((list) =>
          list.map((item) => (item.id === updated.id ? updated : item)),
        );
      },
      onError: (msg) => {
        if (!this.destroyed) {
          this._mutationError.set(msg);
        }
      },
    });
  }

  markAllAsRead(): void {
    this.syncSessionBoundary();
    this._mutationError.set(null);
    this.indicatorStore.executeMarkAllRead({
      useIndicatorMutationError: false,
      skipPostRefresh: true,
      onSuccess: () => {
        if (this.destroyed) {
          return;
        }
        this.lastHandledSyncRevision = this.indicatorStore.syncRevision();
        if (!this._query().unreadOnly) {
          const nowIso = new Date().toISOString();
          this._items.update((list) =>
            list.map((item) =>
              item.readStatus ? item : { ...item, readStatus: true, readAt: item.readAt ?? nowIso },
            ),
          );
        }
        this.refresh();
      },
      onError: (msg) => {
        if (!this.destroyed) {
          this._mutationError.set(msg);
        }
      },
    });
  }

  clearMutationError(): void {
    this._mutationError.set(null);
  }

  private syncSessionBoundary(): void {
    const authenticated = this.authStore.isAuthenticated();
    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    if (!authenticated || userId === null) {
      this.resetForSessionBoundary();
      return;
    }
    if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
      this.resetForSessionBoundary();
      this.lastSyncedEpoch = epoch;
      this.lastSyncedUserId = userId;
    }
  }

  private isStaleRequest(req: NotificationCenterLoadRequest): boolean {
    return req.revision !== this.revision || this.isSessionInvalidated(req.epoch, req.userId);
  }

  private isSessionInvalidated(epoch: number, userId: number): boolean {
    return (
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== epoch ||
      this.authStore.user()?.userId !== userId
    );
  }

  private cancelPendingMutations(): void {
    this.cancelMutations$.next();
  }

  private resetForSessionBoundary(): void {
    this.revision += 1;
    this.cancelPendingMutations();
    this._items.set([]);
    this._totalElements.set(0);
    this._totalPages.set(0);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._mutationError.set(null);
    this._recoveredQuery.set(null);
    this._refreshing.set(false);
    this._loadState.set('idle');
  }
}
