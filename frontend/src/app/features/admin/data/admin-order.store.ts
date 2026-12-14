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
import {
  catchError,
  forkJoin,
  map,
  Observable,
  of,
  Subject,
  takeUntil,
} from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from '../../orders/data/order-api.service';
import { KnownOrderStatus, OrderDashboardStatsDto, OrderDto } from '../../orders/data/order.model';
import {
  AdminOrderLifecycleAction,
  AdminOrderQuery,
  AdminOrderStatsSummary,
} from './admin-order.model';
import {
  AdminOrderMutationRegistry,
} from './admin-order-mutation-registry.service';
import {
  isValidOrderNumberQuery,
  parseStrictPositiveOrderId,
  validateAdminOrderDto,
  validateAdminOrderPage,
  validateAdminOrderStats,
} from './admin-order.utils';

export type AdminOrderListStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'malformed'
  | 'unauthorized';

export type AdminOrderDetailStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'not-found'
  | 'invalid-id'
  | 'forbidden'
  | 'error'
  | 'malformed';

export type AdminOrderStatsStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'stale'
  | 'unavailable'
  | 'malformed'
  | 'unauthorized';

export interface AdminOrderMutationNotice {
  readonly kind: 'success' | 'info' | 'warning' | 'error';
  readonly message: string;
}

interface CapturedAdminSession {
  readonly epoch: number;
  readonly userId: number;
  readonly email: string;
}

const DEFINITE_REJECTION_STATUSES = new Set([400, 404, 409, 422]);

/**
 * Route-scoped Signal store for `/admin/orders` and `/admin/orders/:orderId`.
 * Separates paginated order list, independent dashboard stats, selected order inspection,
 * sessionEpoch isolation, and interrupted mutation recovery.
 */
@Injectable()
export class AdminOrderStore {
  private readonly authStore = inject(AuthStore);
  private readonly orderApi = inject(OrderApiService);
  private readonly registry = inject(AdminOrderMutationRegistry);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelReads$ = new Subject<void>();
  private readonly cancelDetail$ = new Subject<void>();
  private readonly cancelMutations$ = new Subject<void>();
  private lastSessionMarker: string | null = null;

  private readonly _listStatus = signal<AdminOrderListStatus>('idle');
  private readonly _listError = signal<string | null>(null);
  private readonly _orders = signal<readonly OrderDto[]>([]);
  private readonly _totalElements = signal(0);
  private readonly _totalPages = signal(0);
  private readonly _pageNumber = signal(0);
  private readonly _pageSize = signal(20);
  private readonly _isStale = signal(false);
  private readonly _lastSyncAt = signal<string | null>(null);
  private readonly _outOfRangeRecoveryPage = signal<number | null>(null);

  private readonly _statsStatus = signal<AdminOrderStatsStatus>('idle');
  private readonly _stats = signal<AdminOrderStatsSummary | null>(null);
  private readonly _statsError = signal<string | null>(null);

  private readonly _selectedOrderId = signal<number | null>(null);
  private readonly _detailStatus = signal<AdminOrderDetailStatus>('idle');
  private readonly _detailOrder = signal<OrderDto | null>(null);
  private readonly _detailError = signal<string | null>(null);

  private readonly _mutatingOrderId = signal<number | null>(null);
  private readonly _mutationNotice = signal<AdminOrderMutationNotice | null>(null);

  readonly listStatus = this._listStatus.asReadonly();
  readonly listError = this._listError.asReadonly();
  readonly orders = this._orders.asReadonly();
  readonly totalElements = this._totalElements.asReadonly();
  readonly totalPages = this._totalPages.asReadonly();
  readonly pageNumber = this._pageNumber.asReadonly();
  readonly pageSize = this._pageSize.asReadonly();
  readonly isStale = this._isStale.asReadonly();
  readonly lastSyncAt = this._lastSyncAt.asReadonly();
  readonly outOfRangeRecoveryPage = this._outOfRangeRecoveryPage.asReadonly();

  readonly statsStatus = this._statsStatus.asReadonly();
  readonly stats = this._stats.asReadonly();
  readonly statsError = this._statsError.asReadonly();

  readonly selectedOrderId = this._selectedOrderId.asReadonly();
  readonly detailStatus = this._detailStatus.asReadonly();
  readonly detailOrder = this._detailOrder.asReadonly();
  readonly detailError = this._detailError.asReadonly();

  readonly mutatingOrderId = this._mutatingOrderId.asReadonly();
  readonly mutationNotice = this._mutationNotice.asReadonly();
  readonly isLoading = computed(() => this._listStatus() === 'loading');
  readonly isMutating = computed(() => this._mutatingOrderId() !== null);

  readonly unresolvedRecords = this.registry.records;
  readonly storageCorrupted = this.registry.corrupted;
  readonly hasUnresolvedMutations = this.registry.hasUnresolved;

  constructor() {
    effect(() => {
      const epoch = this.authStore.sessionEpoch();
      const authenticated = this.authStore.isAuthenticated();
      const isAdmin = this.authStore.isAdmin();
      const userId = this.authStore.user()?.userId ?? 0;
      const email = this.authStore.user()?.email ?? '';
      const marker = `${epoch}:${authenticated ? 1 : 0}:${isAdmin ? 1 : 0}:${userId}:${email}`;

      untracked(() => {
        if (this.lastSessionMarker !== null && this.lastSessionMarker !== marker) {
          this.resetAllState();
        } else if (!authenticated || !isAdmin) {
          this.resetAllState();
        }
        this.lastSessionMarker = marker;
      });
    });

    this.destroyRef.onDestroy(() => {
      this.cancelReads$.next();
      this.cancelReads$.complete();
      this.cancelDetail$.next();
      this.cancelDetail$.complete();
      this.cancelMutations$.next();
      this.cancelMutations$.complete();
    });
  }

  loadOrdersAndStats(
    query: AdminOrderQuery,
    preferredOrderId: number | string | null = null,
  ): void {
    const session = this.captureAdminSession();
    if (!session) {
      this.resetAllState();
      this._listStatus.set('unauthorized');
      this._listError.set('Administrator authentication is required.');
      return;
    }

    this.cancelReads$.next();
    this._outOfRangeRecoveryPage.set(null);

    if (query.mode !== 'all' && query.q.trim().length === 0) {
      this._listError.set(null);
      this._isStale.set(false);
      this._orders.set([]);
      this._totalElements.set(0);
      this._totalPages.set(0);
      this._pageNumber.set(0);
      this._pageSize.set(query.size);
      this._listStatus.set('loaded');
      this.loadStatsOnly(session);
      this.resolveInitialDetailSelection(preferredOrderId, [], session);
      return;
    }

    this._listStatus.set('loading');
    this._listError.set(null);
    if (this._stats() === null) {
      this._statsStatus.set('loading');
    }

    const list$: Observable<
      | { readonly ok: true; readonly kind: 'page'; readonly data: PageResponse<OrderDto> }
      | { readonly ok: true; readonly kind: 'single'; readonly data: OrderDto | null }
      | { readonly ok: false; readonly err: unknown }
    > = this.buildListObservable(query);

    const stats$: Observable<
      { readonly ok: true; readonly data: OrderDashboardStatsDto | null }
      | { readonly ok: false; readonly err: unknown }
    > = this.orderApi.getDashboardStats().pipe(
      map((data) => ({ ok: true as const, data })),
      catchError((err: unknown) => of({ ok: false as const, err })),
    );

    forkJoin({ list: list$, stats: stats$ })
      .pipe(takeUntil(this.cancelReads$), takeUntilDestroyed(this.destroyRef))
      .subscribe(({ list, stats }) => {
        if (!this.isSameAdminSession(session)) {
          return;
        }

        if (this.isAuthFailure(list) || this.isAuthFailure(stats)) {
          this.handleUnauthorizedFailure();
          return;
        }

        this.applyStatsResult(stats);
        this.applyListResult(list, query, preferredOrderId, session);
      });
  }

  refreshStatsOnly(): void {
    const session = this.captureAdminSession();
    if (!session) {
      return;
    }
    this.loadStatsOnly(session);
  }

  inspectOrderById(rawOrderId: number | string | null | undefined): void {
    const parsedId = parseStrictPositiveOrderId(rawOrderId);
    if (parsedId === null) {
      this.cancelDetail$.next();
      this._selectedOrderId.set(null);
      this._detailOrder.set(null);
      this._detailStatus.set('invalid-id');
      this._detailError.set('The requested order identifier is invalid.');
      return;
    }

    const session = this.captureAdminSession();
    if (!session) {
      this.handleUnauthorizedFailure();
      return;
    }

    this._selectedOrderId.set(parsedId);
    const fromList = this._orders().find((o) => o.id === parsedId);
    if (fromList) {
      this._detailOrder.set(fromList);
      this._detailStatus.set('loaded');
      this._detailError.set(null);
    } else {
      this._detailStatus.set('loading');
      this._detailOrder.set(null);
      this._detailError.set(null);
    }

    this.fetchOrderDetail(parsedId, session);
  }

  selectOrderFromList(order: OrderDto): void {
    this._selectedOrderId.set(order.id);
    this._detailOrder.set(order);
    this._detailStatus.set('loaded');
    this._detailError.set(null);
  }

  clearSelection(): void {
    this.cancelDetail$.next();
    this._selectedOrderId.set(null);
    this._detailOrder.set(null);
    this._detailStatus.set('idle');
    this._detailError.set(null);
  }

  verifyUnresolvedOrder(orderId: number): void {
    const session = this.captureAdminSession();
    if (!session) {
      this.handleUnauthorizedFailure();
      return;
    }
    this.orderApi
      .getOrderById(orderId)
      .pipe(takeUntil(this.cancelReads$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawOrder) => {
          if (!this.isSameAdminSession(session)) {
            return;
          }
          if (!validateAdminOrderDto(rawOrder)) {
            this.registry.markVerificationFailed(
              orderId,
              'Authoritative verification returned an invalid order payload.',
            );
            return;
          }
          this.syncOrderAcrossState(rawOrder);
          const outcome = this.registry.reconcileWithServerOrder(rawOrder);
          if (outcome === 'confirmed') {
            this._mutationNotice.set({
              kind: 'success',
              message: `Verified server status for Order ${rawOrder.orderNumber}: now ${rawOrder.orderStatus}.`,
            });
            this.loadStatsOnly(session);
          } else if (outcome === 'diverged') {
            this._mutationNotice.set({
              kind: 'info',
              message: `Authoritative server status for Order ${rawOrder.orderNumber} is ${rawOrder.orderStatus}.`,
            });
            this.loadStatsOnly(session);
          }
        },
        error: (err: unknown) => {
          if (!this.isSameAdminSession(session)) {
            return;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.handleUnauthorizedFailure();
            return;
          }
          this.registry.markVerificationFailed(
            orderId,
            this.formatError(err, 'Could not verify order status from server.'),
          );
        },
      });
  }

  executeLifecycleTransition(
    order: OrderDto,
    action: AdminOrderLifecycleAction,
  ): void {
    if (this._mutatingOrderId() !== null) {
      return;
    }
    const session = this.captureAdminSession();
    if (!session) {
      this.handleUnauthorizedFailure();
      return;
    }
    if (this.registry.hasUnresolvedOrder(order.id)) {
      this._mutationNotice.set({
        kind: 'warning',
        message: 'Verify the interrupted status request for this order before making another change.',
      });
      return;
    }

    const begin = this.registry.beginTransition(
      order.id,
      action.kind,
      order.orderStatus as KnownOrderStatus,
      action.targetStatus,
    );
    if (!begin.ok) {
      this._mutationNotice.set({ kind: 'error', message: begin.message });
      return;
    }

    this._mutatingOrderId.set(order.id);
    this._mutationNotice.set(null);

    this.orderApi
      .updateOrderStatus(order.id, action.targetStatus)
      .pipe(takeUntil(this.cancelMutations$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (rawUpdated) => {
          if (!this.isSameAdminSession(session)) {
            this._mutatingOrderId.set(null);
            return;
          }
          this._mutatingOrderId.set(null);

          if (!validateAdminOrderDto(rawUpdated)) {
            this.registry.markAmbiguous(
              order.id,
              'Status update response was malformed. Verify current server state.',
            );
            this.verifyUnresolvedOrder(order.id);
            return;
          }

          this.registry.clearOrder(order.id);
          this.syncOrderAcrossState(rawUpdated);
          this._mutationNotice.set({
            kind: 'success',
            message:
              action.targetStatus === 'CANCELLED'
                ? `Unpaid order ${rawUpdated.orderNumber} cancelled and stock release requested.`
                : `Order ${rawUpdated.orderNumber} updated to ${rawUpdated.orderStatus}.`,
          });
          this.loadStatsOnly(session);
        },
        error: (err: unknown) => {
          if (!this.isSameAdminSession(session)) {
            this._mutatingOrderId.set(null);
            return;
          }
          this._mutatingOrderId.set(null);

          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.registry.clearOrder(order.id);
            this.handleUnauthorizedFailure();
            return;
          }

          if (err instanceof ApiError && DEFINITE_REJECTION_STATUSES.has(err.status)) {
            this.registry.clearOrder(order.id);
            this._mutationNotice.set({
              kind: 'error',
              message: this.formatError(err, 'Order status update could not be applied.'),
            });
            if (err.status === 409) {
              this.fetchOrderDetail(order.id, session, true);
              this.loadStatsOnly(session);
            }
            return;
          }

          this.registry.markAmbiguous(
            order.id,
            `Status update response interrupted while transitioning ${order.orderNumber} to ${action.targetStatus}. Checking authoritative server state...`,
          );
          this._mutationNotice.set({
            kind: 'warning',
            message: `Connection interrupted during status update for ${order.orderNumber}. Verifying server state...`,
          });
          this.verifyUnresolvedOrder(order.id);
        },
      });
  }

  acknowledgeCorruptedStorage(): void {
    this.registry.acknowledgeAndResetCorruptedStorage();
    this._mutationNotice.set({
      kind: 'info',
      message: 'Unreadable local recovery state cleared after administrator confirmation.',
    });
  }

  dismissMutationNotice(): void {
    this._mutationNotice.set(null);
  }

  private buildListObservable(query: AdminOrderQuery): Observable<
    | { readonly ok: true; readonly kind: 'page'; readonly data: PageResponse<OrderDto> }
    | { readonly ok: true; readonly kind: 'single'; readonly data: OrderDto | null }
    | { readonly ok: false; readonly err: unknown }
  > {
    if (query.mode === 'order-number') {
      const q = query.q.trim();
      if (!isValidOrderNumberQuery(q)) {
        return of({
          ok: false as const,
          err: new Error('Order number must contain letters, numbers, or hyphens (1–50 characters).'),
        });
      }
      return this.orderApi.getOrderByNumber(q).pipe(
        map((data) => ({ ok: true as const, kind: 'single' as const, data })),
        catchError((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) {
            return of({ ok: true as const, kind: 'single' as const, data: null });
          }
          return of({ ok: false as const, err });
        }),
      );
    }

    if (query.mode === 'order-id') {
      const id = parseStrictPositiveOrderId(query.q);
      if (id === null) {
        return of({
          ok: false as const,
          err: new Error('Order ID must be a positive whole number.'),
        });
      }
      return this.orderApi.getOrderById(id).pipe(
        map((data) => ({ ok: true as const, kind: 'single' as const, data })),
        catchError((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) {
            return of({ ok: true as const, kind: 'single' as const, data: null });
          }
          return of({ ok: false as const, err });
        }),
      );
    }

    if (query.mode === 'customer-id') {
      const cid = parseStrictPositiveOrderId(query.q);
      if (cid === null) {
        return of({
          ok: false as const,
          err: new Error('Customer ID must be a positive whole number.'),
        });
      }
      return this.orderApi.getOrdersByCustomerId(cid, query.page, query.size).pipe(
        map((data) => ({ ok: true as const, kind: 'page' as const, data })),
        catchError((err: unknown) => of({ ok: false as const, err })),
      );
    }

    return this.orderApi.getAllOrders(query.page, query.size).pipe(
      map((data) => ({ ok: true as const, kind: 'page' as const, data })),
      catchError((err: unknown) => of({ ok: false as const, err })),
    );
  }

  private applyListResult(
    result:
      | { readonly ok: true; readonly kind: 'page'; readonly data: PageResponse<OrderDto> }
      | { readonly ok: true; readonly kind: 'single'; readonly data: OrderDto | null }
      | { readonly ok: false; readonly err: unknown },
    query: AdminOrderQuery,
    preferredOrderId: number | string | null,
    session: CapturedAdminSession,
  ): void {
    if (!result.ok) {
      const hasExisting = this._orders().length > 0;
      this._listError.set(this.formatError(result.err, 'Unable to load customer orders.'));
      if (hasExisting) {
        this._isStale.set(true);
        this._listStatus.set('loaded');
      } else {
        this._listStatus.set('error');
      }
      this.resolveInitialDetailSelection(preferredOrderId, this._orders(), session);
      return;
    }

    if (result.kind === 'single') {
      if (result.data === null) {
        this._orders.set([]);
        this._totalElements.set(0);
        this._totalPages.set(0);
        this._pageNumber.set(0);
        this._pageSize.set(1);
        this._isStale.set(false);
        this._lastSyncAt.set(new Date().toISOString());
        this._listStatus.set('loaded');
        this.resolveInitialDetailSelection(preferredOrderId, [], session);
        return;
      }

      if (!validateAdminOrderDto(result.data)) {
        this._listStatus.set('malformed');
        this._listError.set('Order service returned malformed order details.');
        return;
      }

      const list = [result.data];
      this.reconcileLoadedOrders(list);
      this._orders.set(list);
      this._totalElements.set(1);
      this._totalPages.set(1);
      this._pageNumber.set(0);
      this._pageSize.set(1);
      this._isStale.set(false);
      this._lastSyncAt.set(new Date().toISOString());
      this._listStatus.set('loaded');
      this.resolveInitialDetailSelection(preferredOrderId ?? result.data.id, list, session);
      return;
    }

    const validated = validateAdminOrderPage(result.data);
    if (!validated) {
      this._listStatus.set('malformed');
      this._listError.set('Order service returned an invalid pagination payload.');
      return;
    }

    if (validated.totalPages > 0 && query.page >= validated.totalPages) {
      this._outOfRangeRecoveryPage.set(validated.totalPages - 1);
      return;
    }

    this.reconcileLoadedOrders(validated.content);
    this._orders.set(validated.content);
    this._totalElements.set(validated.totalElements);
    this._totalPages.set(validated.totalPages);
    this._pageNumber.set(validated.number);
    this._pageSize.set(validated.size);
    this._isStale.set(false);
    this._lastSyncAt.set(new Date().toISOString());
    this._listStatus.set('loaded');
    this.resolveInitialDetailSelection(preferredOrderId, validated.content, session);
  }

  private resolveInitialDetailSelection(
    preferredOrderId: number | string | null,
    loadedList: readonly OrderDto[],
    session: CapturedAdminSession,
  ): void {
    if (preferredOrderId !== null) {
      this.inspectOrderById(preferredOrderId);
      return;
    }
    const currentId = this._selectedOrderId();
    if (currentId !== null) {
      const updatedInPage = loadedList.find((o) => o.id === currentId);
      if (updatedInPage) {
        this._detailOrder.set(updatedInPage);
        this._detailStatus.set('loaded');
        this._detailError.set(null);
      } else {
        this.fetchOrderDetail(currentId, session);
      }
      return;
    }
    if (loadedList.length > 0) {
      this.selectOrderFromList(loadedList[0]);
    } else {
      this.clearSelection();
    }
  }

  private fetchOrderDetail(
    orderId: number,
    session: CapturedAdminSession,
    silentKeepList = false,
  ): void {
    this.cancelDetail$.next();
    this.orderApi
      .getOrderById(orderId)
      .pipe(takeUntil(this.cancelDetail$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (raw) => {
          if (!this.isSameAdminSession(session)) {
            return;
          }
          if (!validateAdminOrderDto(raw)) {
            if (!silentKeepList) {
              this._detailStatus.set('malformed');
              this._detailError.set('Order detail payload was malformed.');
            }
            return;
          }
          this.registry.reconcileWithServerOrder(raw);
          this.syncOrderAcrossState(raw);
          this._detailStatus.set('loaded');
          this._detailError.set(null);
        },
        error: (err: unknown) => {
          if (!this.isSameAdminSession(session)) {
            return;
          }
          if (err instanceof ApiError && err.status === 401) {
            this.handleUnauthorizedFailure();
            return;
          }
          if (err instanceof ApiError && err.status === 403) {
            this.handleUnauthorizedFailure();
            return;
          }
          if (err instanceof ApiError && err.status === 404) {
            this._detailOrder.set(null);
            this._detailStatus.set('not-found');
            this._detailError.set(`Order #${orderId} was not found.`);
            return;
          }
          if (this._detailOrder() !== null) {
            this._detailStatus.set('loaded');
            this._detailError.set(
              this.formatError(err, 'Detailed refresh failed; showing list snapshot.'),
            );
            return;
          }
          if (!silentKeepList || this._detailOrder() === null) {
            this._detailStatus.set('error');
            this._detailError.set(this.formatError(err, 'Unable to load order details.'));
          }
        },
      });
  }

  private loadStatsOnly(session: CapturedAdminSession): void {
    if (this._stats() === null) {
      this._statsStatus.set('loading');
    }
    this.orderApi
      .getDashboardStats()
      .pipe(takeUntil(this.cancelReads$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          if (!this.isSameAdminSession(session)) {
            return;
          }
          this.applyStatsResult({ ok: true, data });
        },
        error: (err: unknown) => {
          if (!this.isSameAdminSession(session)) {
            return;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.handleUnauthorizedFailure();
            return;
          }
          this.applyStatsResult({ ok: false, err });
        },
      });
  }

  private applyStatsResult(
    result:
      | { readonly ok: true; readonly data: OrderDashboardStatsDto | null }
      | { readonly ok: false; readonly err: unknown },
  ): void {
    if (!result.ok) {
      this._statsError.set(this.formatError(result.err, 'Order statistics unavailable.'));
      this._statsStatus.set(this._stats() !== null ? 'stale' : 'unavailable');
      return;
    }

    const validated = validateAdminOrderStats(result.data);
    if (!validated) {
      this._statsError.set('Order statistics payload was invalid.');
      this._statsStatus.set(this._stats() !== null ? 'stale' : 'malformed');
      return;
    }

    this._stats.set(validated);
    this._statsError.set(null);
    this._statsStatus.set('loaded');
  }

  private reconcileLoadedOrders(orders: readonly OrderDto[]): void {
    for (const order of orders) {
      this.registry.reconcileWithServerOrder(order);
    }
    for (const unresolved of this.registry.records()) {
      if (!orders.some((o) => o.id === unresolved.orderId)) {
        const session = this.captureAdminSession();
        if (session) {
          this.verifyUnresolvedOrder(unresolved.orderId);
        }
      }
    }
  }

  private syncOrderAcrossState(order: OrderDto): void {
    this._orders.update((list) =>
      list.map((existing) => (existing.id === order.id ? order : existing)),
    );
    if (this._selectedOrderId() === order.id) {
      this._detailOrder.set(order);
      this._detailStatus.set('loaded');
      this._detailError.set(null);
    }
  }

  private isAuthFailure(
    res: { readonly ok: true } | { readonly ok: false; readonly err: unknown },
  ): boolean {
    if (res.ok || !(res.err instanceof ApiError)) {
      return false;
    }
    return res.err.status === 401 || res.err.status === 403;
  }

  private handleUnauthorizedFailure(): void {
    this.resetAllState();
    this._listStatus.set('unauthorized');
    this._statsStatus.set('unauthorized');
    this._detailStatus.set('forbidden');
    this._listError.set('Your administrator authorization could not be verified.');
  }

  private resetAllState(): void {
    this.cancelReads$.next();
    this.cancelDetail$.next();
    this.cancelMutations$.next();
    this._listStatus.set('idle');
    this._listError.set(null);
    this._orders.set([]);
    this._totalElements.set(0);
    this._totalPages.set(0);
    this._pageNumber.set(0);
    this._pageSize.set(20);
    this._isStale.set(false);
    this._lastSyncAt.set(null);
    this._outOfRangeRecoveryPage.set(null);

    this._statsStatus.set('idle');
    this._stats.set(null);
    this._statsError.set(null);

    this._selectedOrderId.set(null);
    this._detailStatus.set('idle');
    this._detailOrder.set(null);
    this._detailError.set(null);

    this._mutatingOrderId.set(null);
    this._mutationNotice.set(null);
  }

  private captureAdminSession(): CapturedAdminSession | null {
    if (!this.authStore.isAuthenticated() || !this.authStore.isAdmin()) {
      return null;
    }
    const user = this.authStore.user();
    if (!user || !Number.isSafeInteger(user.userId) || user.userId < 1) {
      return null;
    }
    return {
      epoch: this.authStore.sessionEpoch(),
      userId: user.userId,
      email: user.email,
    };
  }

  private isSameAdminSession(captured: CapturedAdminSession): boolean {
    const current = this.captureAdminSession();
    return (
      current !== null &&
      current.epoch === captured.epoch &&
      current.userId === captured.userId &&
      current.email === captured.email
    );
  }

  private formatError(err: unknown, fallback: string): string {
    if (err instanceof ApiError) {
      return err.message || fallback;
    }
    if (err instanceof Error && err.message.trim().length > 0) {
      return err.message;
    }
    return fallback;
  }
}
