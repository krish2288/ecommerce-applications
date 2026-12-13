import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  catchError,
  exhaustMap,
  finalize,
  forkJoin,
  of,
  Subject,
  Subscription,
  takeUntil,
  timer,
} from 'rxjs';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from '../../orders/data/order-api.service';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  OrderDto,
} from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import {
  isAbandonedPreClaimPayment,
  isKnownPaymentRecordStatus,
  PaymentLookupOutcome,
} from './payment.model';
import { isPaymentAndOrderFullySynchronized } from './payment-status.utils';

export type PaymentReconciliationEvent =
  | {
      readonly kind: 'snapshot';
      readonly order: OrderDto;
      readonly paymentLookup: PaymentLookupOutcome;
      readonly terminal: boolean;
    }
  | {
      readonly kind: 'transient-error';
      readonly error: ApiError | Error;
      readonly consecutiveErrors: number;
    }
  | {
      readonly kind: 'status-unavailable';
      readonly message: string;
    }
  | {
      readonly kind: 'timed-out';
      readonly pollsExecuted: number;
    };

export interface PaymentReconciliationConfig {
  readonly initialDelayMs?: number;
  readonly intervalMs?: number;
  readonly maxPolls?: number;
  readonly maxConsecutiveErrors?: number;
}

const DEFAULT_INITIAL_DELAY_MS = 1500;
const DEFAULT_INTERVAL_MS = 1500;
const DEFAULT_MAX_POLLS = 20;
const DEFAULT_MAX_CONSECUTIVE_ERRORS = 3;

export function isTerminalReconciliationState(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome,
): boolean {
  if (
    !isKnownOrderStatus(order.orderStatus) ||
    !isKnownOrderPaymentStatus(order.paymentStatus) ||
    !isKnownOrderInventoryStatus(order.inventoryStatus) ||
    !isKnownOrderPaymentClaimStatus(order.paymentClaimStatus) ||
    !isKnownOrderReconciliationStatus(order.reconciliationStatus)
  ) {
    return true;
  }

  if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
    return true;
  }

  if (paymentLookup.kind === 'forbidden') {
    return true;
  }

  if (paymentLookup.kind === 'unavailable') {
    return false;
  }

  if (paymentLookup.kind === 'not-found') {
    if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'FAILED') {
      return true;
    }
    return false;
  }

  const payment = paymentLookup.payment;
  if (!isKnownPaymentRecordStatus(payment.status)) {
    return true;
  }
  if (payment.status === 'UNKNOWN' || order.paymentClaimStatus === 'UNKNOWN') {
    return true;
  }
  if (isAbandonedPreClaimPayment(payment, order.orderStatus)) {
    return true;
  }
  if (payment.status === 'COMPLETED') {
    return isPaymentAndOrderFullySynchronized(order, payment);
  }
  if (payment.status === 'FAILED') {
    return (
      order.orderStatus === 'FAILED' &&
      (order.inventoryStatus === 'RELEASED' || order.inventoryStatus === 'FAILED')
    );
  }
  if (
    payment.status === 'REFUND_PENDING' ||
    payment.status === 'PARTIALLY_REFUNDED' ||
    payment.status === 'REFUNDED' ||
    payment.status === 'REFUND_FAILED'
  ) {
    return true;
  }

  return false;
}

/**
 * Bounded read-only reconciliation monitor combining authoritative `OrderService` and
 * `PaymentService` lookups without overlapping requests (`exhaustMap`) or infinite loops.
 */
@Injectable({ providedIn: 'root' })
export class PaymentReconciliationService {
  private readonly orderApi = inject(OrderApiService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly destroyRef = inject(DestroyRef);

  private activeSub: Subscription | null = null;
  private stopSignal$ = new Subject<void>();

  startMonitoring(
    orderId: number,
    onEvent: (event: PaymentReconciliationEvent) => void,
    config?: PaymentReconciliationConfig,
  ): void {
    this.stop();

    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return;
    }

    const initialDelay = config?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    const interval = config?.intervalMs ?? DEFAULT_INTERVAL_MS;
    const maxPolls = config?.maxPolls ?? DEFAULT_MAX_POLLS;
    const maxErrors = config?.maxConsecutiveErrors ?? DEFAULT_MAX_CONSECUTIVE_ERRORS;

    this.stopSignal$ = new Subject<void>();
    const currentStop$ = this.stopSignal$;
    let pollsExecuted = 0;
    let consecutiveErrors = 0;
    let stoppedNormally = false;

    this.activeSub = timer(initialDelay, interval)
      .pipe(
        takeUntil(currentStop$),
        takeUntilDestroyed(this.destroyRef),
        exhaustMap(() => {
          if (pollsExecuted >= maxPolls) {
            stoppedNormally = true;
            onEvent({ kind: 'timed-out', pollsExecuted });
            this.haltInternal(currentStop$);
            return of(null);
          }

          pollsExecuted += 1;
          return forkJoin({
            order: this.orderApi.getOrderById(orderId),
            paymentLookup: this.paymentApi.lookupPaymentByOrderId(orderId),
          }).pipe(
            catchError((err: unknown) => {
              consecutiveErrors += 1;
              const typedErr =
                err instanceof ApiError
                  ? err
                  : new Error('Unable to check order and payment status right now.');

              if (consecutiveErrors >= maxErrors) {
                stoppedNormally = true;
                onEvent({
                  kind: 'status-unavailable',
                  message:
                    err instanceof ApiError && err.message
                      ? err.message
                      : 'Status verification is temporarily unavailable. Check payment status again shortly.',
                });
                this.haltInternal(currentStop$);
              } else {
                onEvent({ kind: 'transient-error', error: typedErr, consecutiveErrors });
              }
              return of(null);
            }),
          );
        }),
        finalize(() => {
          if (this.stopSignal$ === currentStop$ && !stoppedNormally) {
            this.activeSub = null;
          }
        }),
      )
      .subscribe((snapshot) => {
        if (!snapshot || currentStop$.closed) {
          return;
        }
        if (snapshot.paymentLookup.kind === 'unavailable') {
          consecutiveErrors += 1;
          if (consecutiveErrors >= maxErrors) {
            stoppedNormally = true;
            onEvent({
              kind: 'status-unavailable',
              message: snapshot.paymentLookup.message,
            });
            this.haltInternal(currentStop$);
            return;
          }
        } else {
          consecutiveErrors = 0;
        }

        const terminal = isTerminalReconciliationState(snapshot.order, snapshot.paymentLookup);
        onEvent({
          kind: 'snapshot',
          order: snapshot.order,
          paymentLookup: snapshot.paymentLookup,
          terminal,
        });
        if (terminal) {
          stoppedNormally = true;
          this.haltInternal(currentStop$);
        }
      });
  }

  stop(): void {
    this.haltInternal(this.stopSignal$);
  }

  private haltInternal(signal: Subject<void>): void {
    if (!signal.closed) {
      signal.next();
      signal.complete();
    }
    if (this.activeSub && this.stopSignal$ === signal) {
      this.activeSub.unsubscribe();
      this.activeSub = null;
    }
  }
}
