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
import { OrderApiService } from '../../orders/data/order-api.service';
import { evaluateOrderConfirmation } from '../../orders/data/order-confirmation.utils';
import { PaymentApiService } from './payment-api.service';
import {
  PaymentAttentionNotice,
  PaymentDetailLoadState,
  PaymentDetailOrderContext,
  PaymentDetailRefundSyncState,
  PaymentHistoryBadge,
  PaymentMonetarySummary,
} from './payment-history.model';
import {
  buildPaymentMonetarySummary,
  describeLinkedOrderPayment,
  describePaymentLedgerStatus,
  describePaymentSyncStatus,
  fetchPaymentRefundVerification,
  isValidCustomerPaymentRecord,
  parseStrictPaymentId,
  resolvePaymentAttentionNotice,
  resolvePaymentTimestampInfo,
} from './payment-ledger.utils';
import { PaymentDto, PaymentRefundDto } from './payment.model';
import {
  describePaymentMethodLabel,
  validateExistingPaymentConsistency,
} from './payment-status.utils';

interface PaymentDetailLoadRequest {
  readonly paymentId: number;
  readonly revision: number;
  readonly epoch: number;
  readonly userId: number;
  readonly isRefresh: boolean;
}

interface PaymentDetailLoadResponse {
  readonly request: PaymentDetailLoadRequest;
  readonly ok: boolean;
  readonly payment: PaymentDto | null;
  readonly orderContext: PaymentDetailOrderContext | null;
  readonly refundSync: PaymentDetailRefundSyncState | null;
  readonly errorStatus: number | null;
  readonly errorMessage: string | null;
}

/**
 * Route-scoped read-only Signal store for `/account/payments/:id`.
 * Validates positive integer route IDs prior to HTTP dispatch, fetches `GET /api/payments/:id`
 * and enforces customer ownership & monetary invariants BEFORE loading dependent order/refund
 * details, reconciles embedded vs `/refunds` data without misreporting inconsistent amounts,
 * cancels superseded requests on route switches, and clears all private financial state on
 * logout or account switch.
 */
@Injectable()
export class PaymentDetailStore {
  private readonly authStore = inject(AuthStore);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly orderApi = inject(OrderApiService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly loadRequests$ = new Subject<PaymentDetailLoadRequest>();

  private readonly _paymentId = signal<number | null>(null);
  private readonly _loadState = signal<PaymentDetailLoadState>('idle');
  private readonly _refreshing = signal(false);
  private readonly _errorStatus = signal<number | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _payment = signal<PaymentDto | null>(null);
  private readonly _orderContext = signal<PaymentDetailOrderContext | null>(null);
  private readonly _refundSync = signal<PaymentDetailRefundSyncState | null>(null);

  private revision = 0;
  private lastSyncedEpoch: number | null = this.authStore.sessionEpoch();
  private lastSyncedUserId: number | null = this.authStore.user()?.userId ?? null;

  readonly paymentId = this._paymentId.asReadonly();
  readonly loadState = this._loadState.asReadonly();
  readonly refreshing = this._refreshing.asReadonly();
  readonly errorStatus = this._errorStatus.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();
  readonly payment = this._payment.asReadonly();
  readonly orderContext = this._orderContext.asReadonly();
  readonly refundSync = this._refundSync.asReadonly();

  readonly statusBadge = computed<PaymentHistoryBadge | null>(() => {
    const pay = this._payment();
    const ord = this._orderContext()?.status === 'verified' ? this._orderContext()?.order : null;
    return pay ? describePaymentLedgerStatus(pay, ord) : null;
  });

  readonly syncBadge = computed<PaymentHistoryBadge | null>(() => {
    const pay = this._payment();
    return pay ? describePaymentSyncStatus(pay) : null;
  });

  readonly linkedOrderPayment = computed(() => {
    const pay = this._payment();
    const ctx = this._orderContext();
    if (!pay || ctx?.status !== 'verified' || !ctx.order) {
      return null;
    }
    return describeLinkedOrderPayment(ctx.order, pay);
  });

  readonly methodLabel = computed<string | null>(() => {
    const pay = this._payment();
    return pay ? describePaymentMethodLabel(pay.paymentMethod) : null;
  });

  readonly eventDispatchLabel = computed<string | null>(() => {
    const pay = this._payment();
    if (!pay || !pay.eventDispatchStatus) {
      return null;
    }
    const ctx = this._orderContext();
    switch (pay.eventDispatchStatus) {
      case 'SENT': {
        const orderSynced =
          ctx?.status === 'verified' &&
          ctx.order !== null &&
          (ctx.order.paymentStatus === 'COMPLETED' || ctx.order.paymentStatus === 'REFUNDED');
        return orderSynced
          ? 'Event dispatched (order reflects payment)'
          : 'Event dispatched (order reflection unverified)';
      }
      case 'PENDING':
        return 'Dispatch pending';
      case 'FAILED':
        return 'Outbox dispatch pending retry';
      case 'NOT_REQUIRED':
        return 'Dispatch not required';
      default:
        return 'Dispatch status unrecognized';
    }
  });

  readonly monetary = computed<PaymentMonetarySummary | null>(() => {
    const pay = this._payment();
    return pay ? buildPaymentMonetarySummary(pay) : null;
  });

  readonly timestampInfo = computed(() => {
    const pay = this._payment();
    return pay ? resolvePaymentTimestampInfo(pay) : { timestamp: null, label: 'Transaction date' };
  });

  readonly attentionNotice = computed<PaymentAttentionNotice | null>(() => {
    const pay = this._payment();
    const ord = this._orderContext()?.status === 'verified' ? this._orderContext()?.order : null;
    return pay ? resolvePaymentAttentionNotice(pay, ord) : null;
  });

  readonly refunds = computed<readonly PaymentRefundDto[]>(() => {
    const sync = this._refundSync();
    if (sync) {
      return sync.refunds;
    }
    return this._payment()?.refunds ?? [];
  });

  constructor() {
    this.loadRequests$
      .pipe(
        switchMap((req) =>
          this.paymentApi.getPaymentById(req.paymentId).pipe(
            switchMap((rawPayment) => {
              if (this.isStaleRequest(req)) {
                return of<PaymentDetailLoadResponse>({
                  request: req,
                  ok: false,
                  payment: null,
                  orderContext: null,
                  refundSync: null,
                  errorStatus: null,
                  errorMessage: null,
                });
              }

              const candidate = rawPayment as Partial<PaymentDto> | null | undefined;
              if (
                candidate &&
                typeof candidate === 'object' &&
                typeof candidate.customerId === 'number' &&
                candidate.customerId !== req.userId
              ) {
                return of<PaymentDetailLoadResponse>({
                  request: req,
                  ok: false,
                  payment: null,
                  orderContext: null,
                  refundSync: null,
                  errorStatus: 403,
                  errorMessage: 'You are not authorized to access this payment record.',
                });
              }

              if (
                !isValidCustomerPaymentRecord(rawPayment, req.userId) ||
                rawPayment.id !== req.paymentId
              ) {
                return of<PaymentDetailLoadResponse>({
                  request: req,
                  ok: false,
                  payment: null,
                  orderContext: null,
                  refundSync: null,
                  errorStatus: null,
                  errorMessage:
                    'Payment record returned malformed or inconsistent monetary data.',
                });
              }

              const payment: PaymentDto = {
                ...rawPayment,
                transactions: Array.isArray(rawPayment.transactions) ? rawPayment.transactions : [],
                refunds: Array.isArray(rawPayment.refunds) ? rawPayment.refunds : [],
              };

              const orderContext$ = this.fetchOrderContext(payment, req.userId);
              const refundSync$ = fetchPaymentRefundVerification(this.paymentApi, payment);

              return forkJoin({ orderContext: orderContext$, refundOutcome: refundSync$ }).pipe(
                map(({ orderContext, refundOutcome }): PaymentDetailLoadResponse => {
                  if (refundOutcome.forbidden) {
                    return {
                      request: req,
                      ok: false,
                      payment: null,
                      orderContext: null,
                      refundSync: null,
                      errorStatus: 403,
                      errorMessage:
                        'You are not authorized to access refund records for this payment.',
                    };
                  }

                  const reconciledOrderContext =
                    orderContext.status === 'verified' && orderContext.order
                      ? {
                          ...orderContext,
                          confirmationEval: evaluateOrderConfirmation(
                            orderContext.order,
                            { kind: 'found', payment },
                            req.userId,
                            refundOutcome.state,
                          ),
                        }
                      : orderContext;

                  return {
                    request: req,
                    ok: true,
                    payment,
                    orderContext: reconciledOrderContext,
                    refundSync: refundOutcome.state,
                    errorStatus: null,
                    errorMessage: null,
                  };
                }),
              );
            }),
            catchError((err: unknown) => {
              const status = err instanceof ApiError ? err.status || null : null;
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to load payment details right now.';
              return of<PaymentDetailLoadResponse>({
                request: req,
                ok: false,
                payment: null,
                orderContext: null,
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
        this._refreshing.set(false);

        if (!res.ok || !res.payment) {
          this._payment.set(null);
          this._orderContext.set(null);
          this._refundSync.set(null);
          this._errorStatus.set(res.errorStatus);
          this._errorMessage.set(res.errorMessage ?? 'Unable to load payment details.');
          this._loadState.set('error');
          return;
        }

        this._payment.set(res.payment);
        this._orderContext.set(res.orderContext);
        this._refundSync.set(res.refundSync);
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
      this.resetForSessionBoundary();
      this.loadRequests$.complete();
    });
  }

  loadPayment(rawPaymentId: string | number | null | undefined): void {
    const parsed = parseStrictPaymentId(rawPaymentId);
    this.revision += 1;
    this._refreshing.set(false);
    this._payment.set(null);
    this._orderContext.set(null);
    this._refundSync.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);

    if (parsed === null) {
      this._paymentId.set(null);
      this._loadState.set('invalid-id');
      return;
    }

    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      this._paymentId.set(parsed);
      this._loadState.set('error');
      this._errorStatus.set(401);
      this._errorMessage.set('Sign in with your customer account to view payment details.');
      return;
    }

    this._paymentId.set(parsed);
    this._loadState.set('loading');
    this.loadRequests$.next({
      paymentId: parsed,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
      isRefresh: false,
    });
  }

  refresh(): void {
    const id = this._paymentId();
    const userId = this.authStore.user()?.userId ?? null;
    if (id === null || !this.authStore.isAuthenticated() || userId === null) {
      return;
    }
    this.revision += 1;
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    if (this._payment() !== null) {
      this._refreshing.set(true);
    } else {
      this._loadState.set('loading');
    }
    this.loadRequests$.next({
      paymentId: id,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
      isRefresh: true,
    });
  }

  private fetchOrderContext(payment: PaymentDto, expectedUserId: number) {
    return this.orderApi.getOrderById(payment.orderId).pipe(
      map((order): PaymentDetailOrderContext => {
        if (order.customerId !== expectedUserId || order.id !== payment.orderId) {
          return {
            status: 'mismatch',
            order: null,
            confirmationEval: null,
            errorMessage:
              'Linked order record did not match this payment or customer account.',
          };
        }

        const consistency = validateExistingPaymentConsistency(payment, order, expectedUserId);
        if (!consistency.consistent) {
          return {
            status: 'mismatch',
            order: null,
            confirmationEval: null,
            errorMessage:
              consistency.blockingReason ??
              'Linked order monetary total or identity does not match this payment.',
          };
        }

        const confirmationEval = evaluateOrderConfirmation(
          order,
          { kind: 'found', payment },
          expectedUserId,
        );
        return {
          status: 'verified',
          order,
          confirmationEval,
          errorMessage: null,
        };
      }),
      catchError((err: unknown) => {
        if (err instanceof ApiError) {
          if (err.status === 403) {
            return of<PaymentDetailOrderContext>({
              status: 'forbidden',
              order: null,
              confirmationEval: null,
              errorMessage: err.message || 'You are not authorized to inspect the linked order.',
            });
          }
          if (err.status === 404 || err.status === 400) {
            return of<PaymentDetailOrderContext>({
              status: 'not-found',
              order: null,
              confirmationEval: null,
              errorMessage: err.message || 'Linked order record was not found.',
            });
          }
          return of<PaymentDetailOrderContext>({
            status: 'unavailable',
            order: null,
            confirmationEval: null,
            errorMessage:
              err.message ||
              'Order Service is temporarily unavailable to verify order reference and receipt eligibility.',
          });
        }
        return of<PaymentDetailOrderContext>({
          status: 'unavailable',
          order: null,
          confirmationEval: null,
          errorMessage:
            'Order Service is temporarily unavailable to verify order reference and receipt eligibility.',
        });
      }),
    );
  }

  private isStaleRequest(req: PaymentDetailLoadRequest): boolean {
    return (
      req.revision !== this.revision ||
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== req.epoch ||
      this.authStore.user()?.userId !== req.userId
    );
  }

  private resetForSessionBoundary(): void {
    this.revision += 1;
    this._paymentId.set(null);
    this._loadState.set('idle');
    this._refreshing.set(false);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._payment.set(null);
    this._orderContext.set(null);
    this._refundSync.set(null);
  }
}
