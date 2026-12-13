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
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { PaymentDetailRefundSyncState } from '../../payments/data/payment-history.model';
import {
  fetchPaymentRefundVerification,
  hasRefundSignal,
} from '../../payments/data/payment-ledger.utils';
import { PaymentDto, PaymentLookupOutcome } from '../../payments/data/payment.model';
import {
  PaymentReconciliationEvent,
  PaymentReconciliationService,
} from '../../payments/data/payment-reconciliation.service';
import { OrderApiService } from './order-api.service';
import {
  OrderConfirmationEvaluation,
  OrderConfirmationLoadState,
} from './order-confirmation.model';
import {
  evaluateOrderConfirmation,
  parseStrictConfirmationOrderId,
} from './order-confirmation.utils';
import { OrderDto } from './order.model';

interface ConfirmationLoadRequest {
  readonly orderId: number;
  readonly revision: number;
  readonly epoch: number;
  readonly userId: number;
}

interface ConfirmationLoadResponse {
  readonly request: ConfirmationLoadRequest;
  readonly ok: boolean;
  readonly order: OrderDto | null;
  readonly paymentLookup: PaymentLookupOutcome | null;
  readonly refundSync: PaymentDetailRefundSyncState | null;
  readonly errorStatus: number | null;
  readonly errorMessage: string | null;
}

/**
 * Route-scoped read-only confirmation store for `/orders/:orderId/confirmation`.
 * Establishes order ownership via `GET /api/orders/:orderId` BEFORE querying
 * `GET /api/payments/order/:orderId`, runs bounded read-only reconciliation for
 * synchronization-pending orders, cancels stale route requests, and clears all
 * sensitive order/payment state immediately on logout or account switch.
 */
@Injectable()
export class OrderConfirmationStore {
  private readonly authStore = inject(AuthStore);
  private readonly orderApi = inject(OrderApiService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly reconciliation = inject(PaymentReconciliationService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly loadRequests$ = new Subject<ConfirmationLoadRequest>();

  private readonly _orderId = signal<number | null>(null);
  private readonly _loadState = signal<OrderConfirmationLoadState>('idle');
  private readonly _errorStatus = signal<number | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _order = signal<OrderDto | null>(null);
  private readonly _paymentLookup = signal<PaymentLookupOutcome | null>(null);
  private readonly _refundSync = signal<PaymentDetailRefundSyncState | null>(null);
  private readonly _pollingActive = signal<boolean>(false);
  private readonly _pollingTimedOut = signal<boolean>(false);

  private revision = 0;
  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;

  readonly orderId = this._orderId.asReadonly();
  readonly loadState = this._loadState.asReadonly();
  readonly errorStatus = this._errorStatus.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();
  readonly order = this._order.asReadonly();
  readonly paymentLookup = this._paymentLookup.asReadonly();
  readonly refundSync = this._refundSync.asReadonly();
  readonly pollingActive = this._pollingActive.asReadonly();
  readonly pollingTimedOut = this._pollingTimedOut.asReadonly();

  readonly payment = computed<PaymentDto | null>(() => {
    const lookup = this._paymentLookup();
    return lookup?.kind === 'found' ? lookup.payment : null;
  });

  readonly evaluation = computed<OrderConfirmationEvaluation | null>(() => {
    const ord = this._order();
    const lookup = this._paymentLookup();
    if (!ord || !lookup) {
      return null;
    }
    const userId = this.authStore.user()?.userId ?? null;
    return evaluateOrderConfirmation(ord, lookup, userId, this._refundSync());
  });

  constructor() {
    this.loadRequests$
      .pipe(
        switchMap((req) =>
          this.orderApi.getOrderById(req.orderId).pipe(
            switchMap((order) => {
              if (this.isStaleRequest(req)) {
                return of<ConfirmationLoadResponse>({
                  request: req,
                  ok: false,
                  order: null,
                  paymentLookup: null,
                  refundSync: null,
                  errorStatus: null,
                  errorMessage: null,
                });
              }

              if (order.customerId !== req.userId) {
                return of<ConfirmationLoadResponse>({
                  request: req,
                  ok: false,
                  order: null,
                  paymentLookup: null,
                  refundSync: null,
                  errorStatus: 403,
                  errorMessage: 'You are not authorized to view this order confirmation.',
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
                switchMap(({ resolvedOrder, paymentLookup }) => {
                  if (paymentLookup.kind !== 'found') {
                    return of<ConfirmationLoadResponse>({
                      request: req,
                      ok: true,
                      order: resolvedOrder,
                      paymentLookup,
                      refundSync: null,
                      errorStatus: null,
                      errorMessage: null,
                    });
                  }

                  return fetchPaymentRefundVerification(
                    this.paymentApi,
                    paymentLookup.payment,
                    resolvedOrder.paymentStatus,
                  ).pipe(
                    map((refundOutcome): ConfirmationLoadResponse => {
                      if (refundOutcome.forbidden) {
                        return {
                          request: req,
                          ok: false,
                          order: null,
                          paymentLookup: null,
                          refundSync: null,
                          errorStatus: 403,
                          errorMessage:
                            refundOutcome.state.notice ??
                            'You are not authorized to access refund records for this order.',
                        };
                      }
                      return {
                        request: req,
                        ok: true,
                        order: resolvedOrder,
                        paymentLookup,
                        refundSync: refundOutcome.state,
                        errorStatus: null,
                        errorMessage: null,
                      };
                    }),
                  );
                }),
              );
            }),
            catchError((err: unknown) => {
              const status = err instanceof ApiError ? err.status || null : null;
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to load order confirmation details right now.';
              return of<ConfirmationLoadResponse>({
                request: req,
                ok: false,
                order: null,
                paymentLookup: null,
                refundSync: null,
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
        if (!res.ok || !res.order || !res.paymentLookup) {
          this._order.set(null);
          this._paymentLookup.set(null);
          this._refundSync.set(null);
          this._errorStatus.set(res.errorStatus);
          this._errorMessage.set(
            res.errorMessage ?? 'Unable to verify authoritative order confirmation.',
          );
          this._loadState.set('error');
          return;
        }

        if (res.paymentLookup.kind === 'forbidden') {
          this._order.set(null);
          this._paymentLookup.set(null);
          this._refundSync.set(null);
          this._errorStatus.set(403);
          this._errorMessage.set(res.paymentLookup.message);
          this._loadState.set('error');
          return;
        }

        this._order.set(res.order);
        this._paymentLookup.set(res.paymentLookup);
        this._refundSync.set(res.refundSync);
        this._errorStatus.set(null);
        this._errorMessage.set(null);
        this._loadState.set('loaded');

        const evalResult = evaluateOrderConfirmation(
          res.order,
          res.paymentLookup,
          res.request.userId,
          res.refundSync,
        );
        if (evalResult.shouldPoll) {
          this.startBoundedReconciliation(res.request);
        } else {
          this.stopPolling();
        }
      });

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
          const isInitial = this.lastSyncedEpoch === null && this.lastSyncedUserId === null;
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
          if (!isInitial) {
            this.resetForSessionBoundary();
            this.lastSyncedEpoch = epoch;
            this.lastSyncedUserId = userId;
          }
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.revision += 1;
      this.stopPolling();
      this.loadRequests$.complete();
      this._order.set(null);
      this._paymentLookup.set(null);
      this._refundSync.set(null);
    });
  }

  loadConfirmation(rawOrderId: string | number | null | undefined): void {
    const parsed = parseStrictConfirmationOrderId(rawOrderId);
    this.revision += 1;
    this.stopPolling();
    this._order.set(null);
    this._paymentLookup.set(null);
    this._refundSync.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);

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
      this._errorMessage.set('Sign in with your customer account to view this order confirmation.');
      return;
    }

    this._orderId.set(parsed);
    this._loadState.set('loading');
    this.loadRequests$.next({
      orderId: parsed,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
    });
  }

  refresh(): void {
    const id = this._orderId();
    if (id === null || this._loadState() === 'loading') {
      return;
    }
    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      this._loadState.set('error');
      this._errorStatus.set(401);
      this._errorMessage.set('Sign in with your customer account to check confirmation status.');
      return;
    }
    this.revision += 1;
    this.stopPolling();
    this._loadState.set('loading');
    this.loadRequests$.next({
      orderId: id,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
    });
  }

  private startBoundedReconciliation(req: ConfirmationLoadRequest): void {
    this.stopPolling();
    this._pollingActive.set(true);
    this._pollingTimedOut.set(false);

    this.reconciliation.startMonitoring(req.orderId, (event: PaymentReconciliationEvent) => {
      if (this.isStaleRequest(req)) {
        this.stopPolling();
        return;
      }

      if (event.kind === 'snapshot') {
        if (event.order.customerId !== req.userId) {
          this.stopPolling();
          this._order.set(null);
          this._paymentLookup.set(null);
          this._refundSync.set(null);
          this._errorStatus.set(403);
          this._errorMessage.set('Order ownership verification failed.');
          this._loadState.set('error');
          return;
        }
        if (
          event.paymentLookup.kind === 'found' &&
          (hasRefundSignal(event.paymentLookup.payment) || event.order.paymentStatus === 'REFUNDED')
        ) {
          const foundPayment = event.paymentLookup.payment;
          fetchPaymentRefundVerification(
            this.paymentApi,
            foundPayment,
            event.order.paymentStatus,
          )
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe((refundOutcome) => {
              if (this.isStaleRequest(req)) {
                return;
              }
              if (refundOutcome.forbidden) {
                this.stopPolling();
                this._order.set(null);
                this._paymentLookup.set(null);
                this._refundSync.set(null);
                this._errorStatus.set(403);
                this._errorMessage.set(
                  refundOutcome.state.notice ??
                    'You are not authorized to access refund records for this order.',
                );
                this._loadState.set('error');
                return;
              }
              this.applySnapshotOutcome(
                req,
                event.order,
                event.paymentLookup,
                refundOutcome.state,
                event.terminal,
              );
            });
          return;
        }

        this.applySnapshotOutcome(req, event.order, event.paymentLookup, null, event.terminal);
        return;
      }

      if (event.kind === 'timed-out' || event.kind === 'status-unavailable') {
        this._pollingActive.set(false);
        this._pollingTimedOut.set(true);
      }
    });
  }

  private applySnapshotOutcome(
    req: ConfirmationLoadRequest,
    order: OrderDto,
    paymentLookup: PaymentLookupOutcome,
    refundSync: PaymentDetailRefundSyncState | null,
    terminal: boolean,
  ): void {
    this._order.set(order);
    this._paymentLookup.set(paymentLookup);
    this._refundSync.set(refundSync);

    const nextEval = evaluateOrderConfirmation(order, paymentLookup, req.userId, refundSync);
    if (terminal || !nextEval.shouldPoll) {
      this._pollingActive.set(false);
      this.reconciliation.stop();
    }
  }

  private stopPolling(): void {
    this.reconciliation.stop();
    this._pollingActive.set(false);
    this._pollingTimedOut.set(false);
  }

  private isStaleRequest(req: ConfirmationLoadRequest): boolean {
    return (
      req.revision !== this.revision ||
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== req.epoch ||
      this.authStore.user()?.userId !== req.userId
    );
  }

  private resetForSessionBoundary(): void {
    this.revision += 1;
    this.stopPolling();
    this._order.set(null);
    this._paymentLookup.set(null);
    this._refundSync.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._loadState.set('idle');
  }
}
