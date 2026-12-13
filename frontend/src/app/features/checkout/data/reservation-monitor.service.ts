import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  catchError,
  exhaustMap,
  finalize,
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
  isKnownOrderPaymentStatus,
  isKnownOrderStatus,
  OrderDto,
} from '../../orders/data/order.model';

export type ReservationPollEvent =
  | { readonly kind: 'order-updated'; readonly order: OrderDto; readonly terminal: boolean }
  | { readonly kind: 'transient-error'; readonly error: ApiError | Error; readonly consecutiveErrors: number }
  | { readonly kind: 'status-unavailable'; readonly message: string }
  | { readonly kind: 'timed-out'; readonly pollsExecuted: number };

export type ReservationMonitorMode = 'reservation' | 'cancellation-release';

export interface ReservationMonitorConfig {
  readonly initialDelayMs?: number;
  readonly intervalMs?: number;
  readonly maxPolls?: number;
  readonly maxConsecutiveErrors?: number;
  readonly mode?: ReservationMonitorMode;
}

const DEFAULT_INITIAL_DELAY_MS = 1500;
const DEFAULT_INTERVAL_MS = 1500;
const DEFAULT_MAX_POLLS = 20;
const DEFAULT_MAX_CONSECUTIVE_ERRORS = 3;

export function isTerminalOrStableOrderState(
  order: OrderDto,
  mode: ReservationMonitorMode = 'reservation',
): boolean {
  if (
    !isKnownOrderStatus(order.orderStatus) ||
    !isKnownOrderPaymentStatus(order.paymentStatus) ||
    !isKnownOrderInventoryStatus(order.inventoryStatus)
  ) {
    return true;
  }

  if (mode === 'cancellation-release') {
    if (order.orderStatus !== 'CANCELLED') {
      return true;
    }
    if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
      return true;
    }
    return order.inventoryStatus === 'RELEASED' || order.inventoryStatus === 'FAILED';
  }

  if (order.orderStatus !== 'PENDING') {
    return true;
  }

  return (
    order.inventoryStatus === 'RESERVED' ||
    order.inventoryStatus === 'FAILED' ||
    order.inventoryStatus === 'RELEASED'
  );
}

/**
 * Bounded single-stream read-only reservation status monitor (`exhaustMap` prevents overlapping GETs).
 * Automatically halts on terminal reservation/order outcomes, unrecognized enum states,
 * transient failure thresholds, exhaustion of the polling budget, explicit cancellation, or destruction.
 */
@Injectable({ providedIn: 'root' })
export class ReservationMonitorService {
  private readonly orderApi = inject(OrderApiService);
  private readonly destroyRef = inject(DestroyRef);

  private activeSub: Subscription | null = null;
  private stopSignal$ = new Subject<void>();

  startMonitoring(
    orderId: number,
    onEvent: (event: ReservationPollEvent) => void,
    config?: ReservationMonitorConfig,
  ): void {
    this.stop();

    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return;
    }

    const initialDelay = config?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    const interval = config?.intervalMs ?? DEFAULT_INTERVAL_MS;
    const maxPolls = config?.maxPolls ?? DEFAULT_MAX_POLLS;
    const maxErrors = config?.maxConsecutiveErrors ?? DEFAULT_MAX_CONSECUTIVE_ERRORS;
    const mode = config?.mode ?? 'reservation';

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
          return this.orderApi.getOrderById(orderId).pipe(
            catchError((err: unknown) => {
              consecutiveErrors += 1;
              const typedErr =
                err instanceof ApiError
                  ? err
                  : new Error('Unable to check reservation status right now.');

              if (consecutiveErrors >= maxErrors) {
                stoppedNormally = true;
                onEvent({
                  kind: 'status-unavailable',
                  message:
                    err instanceof ApiError
                      ? err.message
                      : 'Order status is temporarily unavailable. Retry checking status manually.',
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
          if (!stoppedNormally && this.activeSub) {
            this.activeSub = null;
          }
        }),
      )
      .subscribe((order) => {
        if (!order) {
          return;
        }
        consecutiveErrors = 0;
        const terminal = isTerminalOrStableOrderState(order, mode);
        onEvent({ kind: 'order-updated', order, terminal });
        if (terminal) {
          stoppedNormally = true;
          this.haltInternal(currentStop$);
        } else if (pollsExecuted >= maxPolls) {
          stoppedNormally = true;
          onEvent({ kind: 'timed-out', pollsExecuted });
          this.haltInternal(currentStop$);
        }
      });
  }

  stop(): void {
    if (this.activeSub) {
      this.haltInternal(this.stopSignal$);
    }
  }

  private haltInternal(signal: Subject<void>): void {
    if (!signal.closed) {
      signal.next();
      signal.complete();
    }
    this.activeSub?.unsubscribe();
    this.activeSub = null;
  }
}
