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
import { catchError, forkJoin, map, of, Subject, switchMap } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  ReservationMonitorService,
  ReservationPollEvent,
} from '../../checkout/data/reservation-monitor.service';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { PaymentDto, PaymentLookupOutcome } from '../../payments/data/payment.model';
import { PaymentSubmissionStorage } from '../../payments/data/payment-submission.storage';
import { OrderApiService } from './order-api.service';
import {
  deriveCancelledOrderState,
  OrderCancellationService,
} from './order-cancellation.service';
import {
  OrderCancellationEligibility,
  OrderCancellationState,
  OrderDetailLoadState,
  OrderDetailPaymentPresentation,
  OrderLifecycleEvaluation,
} from './order-detail.model';
import {
  evaluateCancellationEligibility,
  evaluateOrderDetailPayment,
  parseStrictOrderDetailId,
} from './order-detail.utils';
import { evaluateOrderLifecycle } from './order-tracking.utils';
import { OrderDto } from './order.model';

interface OrderDetailLoadRequest {
  readonly orderId: number;
  readonly revision: number;
  readonly epoch: number;
  readonly userId: number;
  readonly isRefresh: boolean;
}

interface OrderDetailLoadResponse {
  readonly request: OrderDetailLoadRequest;
  readonly ok: boolean;
  readonly order: OrderDto | null;
  readonly paymentLookup: PaymentLookupOutcome | null;
  readonly errorStatus: number | null;
  readonly errorMessage: string | null;
}

/**
 * Route-scoped state coordinator for `/account/orders/:id`.
 * Loads `GET /api/orders/:orderId` and enforces ownership BEFORE querying
 * `GET /api/payments/order/:orderId`, cancels stale route requests on route switches,
 * clears all private order/payment state on session boundaries, coordinates controlled
 * unpaid-order cancellation, and monitors pending inventory release with bounded polling.
 */
@Injectable()
export class OrderDetailStore {
  private readonly authStore = inject(AuthStore);
  private readonly orderApi = inject(OrderApiService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly paymentStorage = inject(PaymentSubmissionStorage);
  private readonly cancellationService = inject(OrderCancellationService);
  private readonly monitor = inject(ReservationMonitorService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly loadRequests$ = new Subject<OrderDetailLoadRequest>();

  private readonly _orderId = signal<number | null>(null);
  private readonly _loadState = signal<OrderDetailLoadState>('idle');
  private readonly _refreshing = signal(false);
  private readonly _errorStatus = signal<number | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _order = signal<OrderDto | null>(null);
  private readonly _paymentLookup = signal<PaymentLookupOutcome | null>(null);
  private readonly _cancellationState = signal<OrderCancellationState>('idle');
  private readonly _cancellationMessage = signal<string | null>(null);
  private readonly _releasePollingActive = signal(false);
  private readonly _releasePollingTimedOut = signal(false);

  private revision = 0;
  private destroyed = false;
  private lastSyncedEpoch: number | null = this.authStore.sessionEpoch();
  private lastSyncedUserId: number | null = this.authStore.user()?.userId ?? null;

  readonly orderId = this._orderId.asReadonly();
  readonly loadState = this._loadState.asReadonly();
  readonly refreshing = this._refreshing.asReadonly();
  readonly errorStatus = this._errorStatus.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();
  readonly order = this._order.asReadonly();
  readonly paymentLookup = this._paymentLookup.asReadonly();
  readonly cancellationState = this._cancellationState.asReadonly();
  readonly cancellationMessage = this._cancellationMessage.asReadonly();
  readonly releasePollingActive = this._releasePollingActive.asReadonly();
  readonly releasePollingTimedOut = this._releasePollingTimedOut.asReadonly();

  readonly payment = computed<PaymentDto | null>(() => {
    const lookup = this._paymentLookup();
    return lookup?.kind === 'found' ? lookup.payment : null;
  });

  readonly lifecycle = computed<OrderLifecycleEvaluation | null>(() => {
    const ord = this._order();
    if (!ord) {
      return null;
    }
    return evaluateOrderLifecycle(ord, this._paymentLookup());
  });

  readonly hasUnresolvedPaymentAttempt = computed(() => {
    const id = this._orderId();
    const userId = this.authStore.user()?.userId ?? null;
    if (id === null || userId === null) {
      return false;
    }
    return (
      this.paymentStorage.loadAttempt(userId, id) !== null ||
      this.paymentStorage.loadUnresolvedMarker(userId, id) !== null
    );
  });

  readonly hasUnresolvedCancellation = computed(() => {
    const id = this._orderId();
    const userId = this.authStore.user()?.userId ?? null;
    if (id === null || userId === null) {
      return false;
    }
    return (
      this._cancellationState() === 'cancellation-unconfirmed' ||
      this._cancellationState() === 'cancelling' ||
      this._cancellationState() === 'validating' ||
      this.cancellationService.hasUnresolvedCancellation(userId, id)
    );
  });

  readonly paymentPresentation = computed<OrderDetailPaymentPresentation | null>(() => {
    const ord = this._order();
    if (!ord) {
      return null;
    }
    const userId = this.authStore.user()?.userId ?? null;
    return evaluateOrderDetailPayment(ord, this._paymentLookup(), userId, {
      hasUnresolvedCancellation: this.hasUnresolvedCancellation(),
      hasUnresolvedPaymentAttempt: this.hasUnresolvedPaymentAttempt(),
    });
  });

  readonly cancellationEligibility = computed<OrderCancellationEligibility>(() => {
    const ord = this._order();
    const userId = this.authStore.user()?.userId ?? null;
    if (!ord) {
      return {
        eligible: false,
        blockingReason: 'Order details have not loaded yet.',
        requiresLookupRefresh: false,
      };
    }
    return evaluateCancellationEligibility(ord, this._paymentLookup(), userId, {
      hasUnresolvedPaymentAttempt: this.hasUnresolvedPaymentAttempt(),
      hasUnresolvedCancellation: this.hasUnresolvedCancellation(),
    });
  });

  constructor() {
    this.loadRequests$
      .pipe(
        switchMap((req) =>
          this.orderApi.getOrderById(req.orderId).pipe(
            switchMap((order) => {
              if (this.isStaleRequest(req)) {
                return of<OrderDetailLoadResponse>({
                  request: req,
                  ok: false,
                  order: null,
                  paymentLookup: null,
                  errorStatus: null,
                  errorMessage: null,
                });
              }

              if (order.customerId !== req.userId) {
                return of<OrderDetailLoadResponse>({
                  request: req,
                  ok: false,
                  order: null,
                  paymentLookup: null,
                  errorStatus: 403,
                  errorMessage: 'You are not authorized to access this order.',
                });
              }

              const items$ = Array.isArray(order.items)
                ? of(order)
                : this.orderApi.getOrderItems(req.orderId).pipe(
                    map((items) => ({ ...order, items })),
                    catchError(() => of(order)),
                  );

              return items$.pipe(
                switchMap((resolvedOrder) =>
                  forkJoin({
                    resolvedOrder: of(resolvedOrder),
                    paymentLookup: this.paymentApi.lookupPaymentByOrderId(req.orderId),
                  }),
                ),
                map(({ resolvedOrder, paymentLookup }): OrderDetailLoadResponse => ({
                  request: req,
                  ok: true,
                  order: resolvedOrder,
                  paymentLookup,
                  errorStatus: null,
                  errorMessage: null,
                })),
              );
            }),
            catchError((err: unknown) => {
              const status = err instanceof ApiError ? err.status || null : null;
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to load order details right now.';
              return of<OrderDetailLoadResponse>({
                request: req,
                ok: false,
                order: null,
                paymentLookup: null,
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

        if (!res.ok || !res.order || !res.paymentLookup) {
          const hadUnconfirmedMarker = this.cancellationService.hasUnresolvedCancellation(
            res.request.userId,
            res.request.orderId,
          );
          if (res.request.isRefresh && this._order() && hadUnconfirmedMarker) {
            this._cancellationState.set('cancellation-unconfirmed');
            this._cancellationMessage.set(
              res.errorMessage ??
                'Unable to reach Order Service to confirm the previous cancellation attempt. Retry refreshing order status.',
            );
            return;
          }
          this._order.set(null);
          this._paymentLookup.set(null);
          this._errorStatus.set(res.errorStatus);
          this._errorMessage.set(res.errorMessage ?? 'Unable to load authoritative order details.');
          this._loadState.set('error');
          this.stopReleasePolling();
          return;
        }

        if (res.paymentLookup.kind === 'forbidden') {
          this._order.set(null);
          this._paymentLookup.set(null);
          this._errorStatus.set(403);
          this._errorMessage.set(res.paymentLookup.message);
          this._loadState.set('error');
          this.stopReleasePolling();
          return;
        }

        this.applyAuthoritativeOrderState(
          res.order,
          res.paymentLookup,
          res.request.userId,
          res.request.isRefresh,
        );
        this._errorStatus.set(null);
        this._errorMessage.set(null);
        this._loadState.set('loaded');
      });

    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || userId === null) {
          this.resetForSessionBoundary(true);
          return;
        }
        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          const isInitial = this.lastSyncedEpoch === null && this.lastSyncedUserId === null;
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
          if (!isInitial) {
            this.resetForSessionBoundary(true);
            this.lastSyncedEpoch = epoch;
            this.lastSyncedUserId = userId;
          }
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.revision += 1;
      this.stopReleasePolling();
      this.loadRequests$.complete();
      this._order.set(null);
      this._paymentLookup.set(null);
    });
  }

  loadOrder(rawOrderId: string | number | null | undefined): void {
    const parsed = parseStrictOrderDetailId(rawOrderId);
    this.revision += 1;
    this.stopReleasePolling();
    this._refreshing.set(false);
    this._order.set(null);
    this._paymentLookup.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._cancellationState.set('idle');
    this._cancellationMessage.set(null);

    if (parsed === null) {
      this._orderId.set(null);
      this._loadState.set('invalid-id');
      return;
    }

    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      this._orderId.set(parsed);
      this._loadState.set('error');
      this._errorStatus.set(401);
      this._errorMessage.set('Sign in with your customer account to view this order.');
      return;
    }

    this._orderId.set(parsed);
    if (this.cancellationService.hasUnresolvedCancellation(userId, parsed)) {
      this._cancellationState.set('cancellation-unconfirmed');
      this._cancellationMessage.set(
        'A previous cancellation request in this session has an unconfirmed outcome. Verifying current order state...',
      );
    }

    this._loadState.set('loading');
    this.loadRequests$.next({
      orderId: parsed,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
      isRefresh: false,
    });
  }

  refresh(): void {
    const id = this._orderId();
    const userId = this.authStore.user()?.userId ?? null;
    if (id === null || !this.authStore.isAuthenticated() || userId === null) {
      return;
    }
    if (
      this._cancellationState() === 'cancelling' ||
      this._cancellationState() === 'validating' ||
      this.cancellationService.isCancelling(id)
    ) {
      return;
    }
    this.revision += 1;
    this.stopReleasePolling();
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    if (this._order() !== null) {
      this._refreshing.set(true);
    } else {
      this._loadState.set('loading');
    }
    this.loadRequests$.next({
      orderId: id,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
      isRefresh: true,
    });
  }

  markConfirming(): void {
    if (this.cancellationEligibility().eligible) {
      this._cancellationState.set('confirming');
    }
  }

  cancelConfirmationDialog(): void {
    if (this._cancellationState() === 'confirming') {
      this._cancellationState.set('idle');
    }
  }

  async executeConfirmedCancellation(): Promise<{
    readonly ok: boolean;
    readonly state: OrderCancellationState;
    readonly message: string | null;
  }> {
    const id = this._orderId();
    const userId = this.authStore.user()?.userId ?? null;
    const currentOrder = this._order();
    if (id === null || userId === null || !currentOrder || currentOrder.id !== id) {
      return { ok: false, state: 'blocked', message: 'Order details are not loaded.' };
    }
    if (this.cancellationService.isCancelling(id)) {
      return {
        ok: false,
        state: 'cancelling',
        message: 'Cancellation request is already in progress.',
      };
    }

    this.stopReleasePolling();
    this.revision += 1;
    this._refreshing.set(false);
    this._cancellationState.set('cancelling');
    this._cancellationMessage.set('Verifying order status and cancelling unpaid order...');

    const expectedEpoch = this.authStore.sessionEpoch();
    const result = await this.cancellationService.executeUnpaidCancellation(id, {
      fallbackOrderNumber: currentOrder.orderNumber,
      shouldAbort: () => this.destroyed || this._orderId() !== id,
    });

    if (
      this.destroyed ||
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== expectedEpoch ||
      this.authStore.user()?.userId !== userId ||
      this._orderId() !== id
    ) {
      return { ok: false, state: 'blocked', message: 'Session or route changed.' };
    }

    if (result.order && result.paymentLookup) {
      this._order.set(result.order);
      this._paymentLookup.set(result.paymentLookup);
    } else if (result.order) {
      this._order.set(result.order);
    }

    this._cancellationState.set(result.state);
    this._cancellationMessage.set(result.message);

    if (result.order && result.order.orderStatus === 'CANCELLED') {
      this.syncCancellationReleaseMonitoring(result.order, userId, expectedEpoch);
    }

    return { ok: result.ok, state: result.state, message: result.message };
  }

  private applyAuthoritativeOrderState(
    order: OrderDto,
    paymentLookup: PaymentLookupOutcome,
    userId: number,
    isRefresh: boolean,
  ): void {
    this._order.set(order);
    this._paymentLookup.set(paymentLookup);

    const hadUnresolvedMarker = this.cancellationService.hasUnresolvedCancellation(userId, order.id);
    const expiredMarker = this.cancellationService.isUnresolvedCancellationExpired(userId, order.id);
    const corruptedMarker = this.cancellationService.isUnresolvedCancellationCorrupted(userId, order.id);

    if (this.cancellationService.reconcileWithAuthoritativeOrder(userId, order)) {
      const derived = deriveCancelledOrderState(order);
      this._cancellationState.set(derived.state);
      this._cancellationMessage.set(
        hadUnresolvedMarker
          ? 'Authoritative refresh confirmed this order is cancelled.'
          : derived.message,
      );
      this.syncCancellationReleaseMonitoring(order, userId, this.authStore.sessionEpoch());
      return;
    }

    if (hadUnresolvedMarker) {
      // Never clear uncertainty merely because a single GET returns PENDING, expired, or hit corrupted storage;
      // retain a protected read-only state until CANCELLED or verified backend proof arrives.
      this._cancellationState.set('cancellation-unconfirmed');
      this._cancellationMessage.set(
        corruptedMarker
          ? 'Stored cancellation recovery state could not be verified cleanly. Payment and repeat cancellation remain locked in read-only mode until Order Service confirms an authoritative terminal status or you sign out.'
          : expiredMarker
          ? isRefresh
            ? 'An unresolved cancellation lock expired locally without server proof of cancellation, and Order Service still shows a non-cancelled status. Payment and repeat cancellation remain paused in read-only mode (browser storage cannot confirm cross-device outcomes).'
            : 'A previous cancellation lock expired locally without confirmation. Refresh status or verify Order Service outcome before taking payment or cancellation actions.'
          : isRefresh
            ? 'Order Service still reports a non-cancelled status, which cannot prove the earlier interrupted cancellation was never applied. Payment and repeat cancellation remain paused in read-only mode.'
            : 'A previous cancellation request outcome could not be confirmed automatically. Payment and repeat cancellation remain locked while read-only inspection is active.',
      );
      return;
    }

    if (paymentLookup.kind === 'unavailable') {
      this._cancellationState.set('unavailable');
      this._cancellationMessage.set(
        'Cancellation is disabled while Payment Service is unavailable.',
      );
      return;
    }

    const eligibility = evaluateCancellationEligibility(order, paymentLookup, userId, {
      hasUnresolvedPaymentAttempt: this.hasUnresolvedPaymentAttempt(),
      hasUnresolvedCancellation: false,
    });
    if (!eligibility.eligible) {
      this._cancellationState.set('blocked');
      this._cancellationMessage.set(null);
    } else {
      this._cancellationState.set('idle');
      this._cancellationMessage.set(null);
    }
  }

  private syncCancellationReleaseMonitoring(
    order: OrderDto,
    expectedUserId: number,
    expectedEpoch: number,
  ): void {
    const needsPoll =
      order.orderStatus === 'CANCELLED' &&
      order.reconciliationStatus !== 'INVENTORY_RECONCILIATION_REQUIRED' &&
      order.inventoryStatus !== 'RELEASED' &&
      order.inventoryStatus !== 'FAILED';

    if (!needsPoll) {
      this.stopReleasePolling();
      return;
    }

    this._releasePollingActive.set(true);
    this._releasePollingTimedOut.set(false);

    this.monitor.startMonitoring(
      order.id,
      (event: ReservationPollEvent) => {
        if (
          !this.authStore.isAuthenticated() ||
          this.authStore.sessionEpoch() !== expectedEpoch ||
          this.authStore.user()?.userId !== expectedUserId ||
          this._orderId() !== order.id
        ) {
          this.stopReleasePolling();
          return;
        }

        if (event.kind === 'order-updated') {
          if (event.order.customerId !== expectedUserId) {
            this.stopReleasePolling();
            return;
          }
          this._order.set(event.order);
          const derived = deriveCancelledOrderState(event.order);
          this._cancellationState.set(derived.state);
          this._cancellationMessage.set(derived.message);
          if (event.terminal) {
            this._releasePollingActive.set(false);
            this._releasePollingTimedOut.set(false);
          }
          return;
        }

        if (event.kind === 'timed-out') {
          this._releasePollingActive.set(false);
          this._releasePollingTimedOut.set(true);
          return;
        }

        if (event.kind === 'status-unavailable') {
          this._releasePollingActive.set(false);
          this._cancellationMessage.set(
            'Order is cancelled, but live inventory release checks are temporarily unavailable. Select Refresh Status to check again.',
          );
        }
      },
      {
        mode: 'cancellation-release',
        initialDelayMs: 1500,
        intervalMs: 1500,
        maxPolls: 20,
      },
    );
  }

  private stopReleasePolling(): void {
    this.monitor.stop();
    this._releasePollingActive.set(false);
    this._releasePollingTimedOut.set(false);
  }

  private isStaleRequest(req: OrderDetailLoadRequest): boolean {
    return (
      req.revision !== this.revision ||
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== req.epoch ||
      this.authStore.user()?.userId !== req.userId
    );
  }

  private resetForSessionBoundary(clearStorageMarkers: boolean): void {
    this.revision += 1;
    this.stopReleasePolling();
    this._orderId.set(null);
    this._loadState.set('idle');
    this._refreshing.set(false);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._order.set(null);
    this._paymentLookup.set(null);
    this._cancellationState.set('idle');
    this._cancellationMessage.set(null);
    if (clearStorageMarkers) {
      this.cancellationService.clearAllMarkers();
    }
  }
}
