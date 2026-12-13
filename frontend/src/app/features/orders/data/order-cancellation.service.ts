import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { PaymentLookupOutcome } from '../../payments/data/payment.model';
import { PaymentSubmissionStorage } from '../../payments/data/payment-submission.storage';
import { OrderApiService } from './order-api.service';
import {
  CancellationUnresolvedMarker,
  OrderCancellationState,
} from './order-detail.model';
import { evaluateCancellationEligibility } from './order-detail.utils';
import { OrderDto } from './order.model';

const CANCELLATION_UNRESOLVED_KEY = 'brevik.order.cancellation-unresolved.v1';
const CANCELLATION_MARKER_TTL_MS = 30 * 60 * 1000;
const MAX_STORED_MARKERS = 50;

const DEFINITE_CANCELLATION_CONFLICT_CODES = new Set([
  'PAID_ORDER_CANNOT_BE_CANCELLED',
  'ORDER_ALREADY_REFUNDED',
  'PAYMENT_CLAIM_ACTIVE',
  'PAYMENT_OUTCOME_UNKNOWN',
  'INVENTORY_ALREADY_CONSUMED',
  'ORDER_CANNOT_BE_CANCELLED',
]);

export interface CancellationUnresolvedStatus {
  readonly marker: CancellationUnresolvedMarker | null;
  readonly expired: boolean;
  readonly corrupted: boolean;
}

export interface CancellationExecutionResult {
  readonly state: OrderCancellationState;
  readonly ok: boolean;
  readonly order: OrderDto | null;
  readonly paymentLookup: PaymentLookupOutcome | null;
  readonly message: string | null;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isValidMarkerEntry(value: unknown): value is CancellationUnresolvedMarker {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<CancellationUnresolvedMarker>;
  return (
    candidate.version === 1 &&
    isPositiveSafeInt(candidate.customerId) &&
    isPositiveSafeInt(candidate.orderId) &&
    typeof candidate.orderNumber === 'string' &&
    candidate.orderNumber.trim().length > 0 &&
    typeof candidate.recordedAt === 'number' &&
    Number.isFinite(candidate.recordedAt) &&
    typeof candidate.expiresAt === 'number' &&
    Number.isFinite(candidate.expiresAt) &&
    candidate.expiresAt > candidate.recordedAt
  );
}

interface ParsedRegistryResult {
  readonly entries: readonly CancellationUnresolvedMarker[];
  readonly corrupted: boolean;
}
function isUncertainCancellationError(err: unknown): boolean {
  if (!(err instanceof ApiError)) {
    return true;
  }
  if (err.isNetworkError || err.status === 0) {
    return true;
  }
  if (
    err.status === 400 ||
    err.status === 401 ||
    err.status === 403 ||
    err.status === 404 ||
    err.status === 409 ||
    err.status === 422
  ) {
    return false;
  }
  return err.status >= 500 || err.kind === 'NETWORK' || err.kind === 'GATEWAY' || err.kind === 'SERVER';
}

export function deriveCancelledOrderState(order: OrderDto): {
  readonly state: OrderCancellationState;
  readonly message: string;
} {
  if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
    return {
      state: 'reconciliation-required',
      message:
        'Order is cancelled, but inventory reconciliation is required. Contact support or refresh status.',
    };
  }
  if (order.inventoryStatus === 'RELEASED') {
    return {
      state: 'cancelled-released',
      message:
        'Order cancelled and reservation release recorded. Items from this order are not returned to your shopping bag.',
    };
  }
  if (order.inventoryStatus === 'FAILED') {
    return {
      state: 'cancelled-inventory-failed',
      message:
        'Order cancelled while inventory reports Stock Unavailable (no confirmed reservation release event recorded). Items are not returned to your shopping bag.',
    };
  }
  return {
    state: 'cancelled-release-pending',
    message:
      'Order cancelled. Monitoring inventory reservation release confirmation — items are not returned to your shopping bag.',
  };
}

/**
 * Single controlled cancellation coordinator shared across `OrderDetailPage` and
 * `OrderReviewPage`. Enforces synchronous duplicate-click locking, fresh authoritative
 * order and payment eligibility revalidation immediately before dispatch, zero automatic
 * mutation retries, and minimal customer/order-scoped unresolved-outcome markers.
 */
@Injectable({ providedIn: 'root' })
export class OrderCancellationService {
  private readonly authStore = inject(AuthStore);
  private readonly orderApi = inject(OrderApiService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly paymentStorage = inject(PaymentSubmissionStorage);
  private readonly storage = inject(SafeStorage);

  private readonly inFlightOrderIds = new Set<number>();

  isCancelling(orderId: number): boolean {
    return this.inFlightOrderIds.has(orderId);
  }

  hasUnresolvedCancellation(expectedCustomerId: number | null, orderId: number): boolean {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(orderId)) {
      return false;
    }
    return this.loadUnresolvedStatus(expectedCustomerId, orderId) !== null;
  }

  isUnresolvedCancellationExpired(expectedCustomerId: number | null, orderId: number): boolean {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(orderId)) {
      return false;
    }
    return this.loadUnresolvedStatus(expectedCustomerId, orderId)?.expired === true;
  }

  isUnresolvedCancellationCorrupted(expectedCustomerId: number | null, orderId: number): boolean {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(orderId)) {
      return false;
    }
    return this.loadUnresolvedStatus(expectedCustomerId, orderId)?.corrupted === true;
  }

  loadUnresolvedMarker(
    expectedCustomerId: number,
    expectedOrderId: number,
  ): CancellationUnresolvedMarker | null {
    return this.loadUnresolvedStatus(expectedCustomerId, expectedOrderId)?.marker ?? null;
  }

  loadUnresolvedStatus(
    expectedCustomerId: number,
    expectedOrderId: number,
  ): CancellationUnresolvedStatus | null {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(expectedOrderId)) {
      return null;
    }
    const registry = this.readMarkerRegistry();
    if (registry.corrupted) {
      // Fail closed: corrupted recovery data must never silently unlock payment or repeat cancellation
      return { marker: null, expired: false, corrupted: true };
    }
    const match = registry.entries.find(
      (entry) => entry.customerId === expectedCustomerId && entry.orderId === expectedOrderId,
    );
    if (!match) {
      return null;
    }
    return {
      marker: match,
      expired: match.expiresAt <= Date.now(),
      corrupted: false,
    };
  }

  clearUnresolvedMarker(expectedCustomerId: number, expectedOrderId: number): void {
    const registry = this.readMarkerRegistry();
    if (registry.corrupted) {
      return;
    }
    const remaining = registry.entries.filter(
      (entry) => !(entry.customerId === expectedCustomerId && entry.orderId === expectedOrderId),
    );
    if (remaining.length === registry.entries.length) {
      return;
    }
    if (remaining.length === 0) {
      this.storage.removeItem(CANCELLATION_UNRESOLVED_KEY);
    } else {
      this.storage.setItem(
        CANCELLATION_UNRESOLVED_KEY,
        JSON.stringify({ version: 2, entries: remaining }),
      );
    }
  }

  /**
   * Clears the matching `(customerId, orderId)` unresolved cancellation marker ONLY when
   * Order Service provides authoritative proof (`orderStatus === 'CANCELLED'`). Never clears
   * markers belonging to other orders, and never clears corrupted recovery storage via an
   * arbitrary `CANCELLED` order response.
   */
  reconcileWithAuthoritativeOrder(expectedCustomerId: number, order: OrderDto): boolean {
    if (!isPositiveSafeInt(expectedCustomerId) || order.customerId !== expectedCustomerId) {
      return false;
    }
    if (order.orderStatus === 'CANCELLED') {
      this.clearUnresolvedMarker(expectedCustomerId, order.id);
      return true;
    }
    return false;
  }

  clearAllMarkers(): void {
    this.storage.removeItem(CANCELLATION_UNRESOLVED_KEY);
  }

  async executeUnpaidCancellation(
    orderId: number,
    options?: {
      readonly fallbackOrderNumber?: string;
      readonly shouldAbort?: () => boolean;
    },
  ): Promise<CancellationExecutionResult> {
    const sessionUserId = this.authStore.user()?.userId ?? null;
    const sessionEpoch = this.authStore.sessionEpoch();

    if (!this.authStore.isAuthenticated() || !isPositiveSafeInt(sessionUserId)) {
      return {
        state: 'blocked',
        ok: false,
        order: null,
        paymentLookup: null,
        message: 'Sign in with your customer account before cancelling an order.',
      };
    }

    if (!isPositiveSafeInt(orderId) || this.inFlightOrderIds.has(orderId)) {
      return {
        state: 'cancelling',
        ok: false,
        order: null,
        paymentLookup: null,
        message: 'Cancellation request is already in progress.',
      };
    }

    this.inFlightOrderIds.add(orderId);

    const isStaleSession = (): boolean =>
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== sessionEpoch ||
      this.authStore.user()?.userId !== sessionUserId;
    const isAborted = (): boolean => isStaleSession() || options?.shouldAbort?.() === true;

    const hadPriorUnresolvedMarker = this.hasUnresolvedCancellation(sessionUserId, orderId);

    try {
      // 1. Fresh authoritative order + payment revalidation immediately before dispatch
      let freshOrder: OrderDto;
      try {
        freshOrder = await firstValueFrom(this.orderApi.getOrderById(orderId));
      } catch (err: unknown) {
        if (isAborted()) {
          return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session or route changed.' };
        }
        const message =
          err instanceof ApiError
            ? err.message
            : 'Unable to verify authoritative order status before cancellation.';
        return {
          state: err instanceof ApiError && (err.status === 403 || err.status === 404) ? 'blocked' : 'unavailable',
          ok: false,
          order: null,
          paymentLookup: null,
          message,
        };
      }

      if (isAborted()) {
        return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session or route changed.' };
      }
      if (freshOrder.customerId !== sessionUserId) {
        return {
          state: 'blocked',
          ok: false,
          order: null,
          paymentLookup: null,
          message: 'You are not authorized to cancel this order.',
        };
      }

      const freshPaymentLookup = await firstValueFrom(this.paymentApi.lookupPaymentByOrderId(orderId));
      if (isAborted()) {
        return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session or route changed.' };
      }

      const localPaymentAttempt =
        this.paymentStorage.loadAttempt(sessionUserId, orderId) !== null ||
        this.paymentStorage.loadUnresolvedMarker(sessionUserId, orderId) !== null;
      const localCancelUnresolved = this.hasUnresolvedCancellation(sessionUserId, orderId);

      const eligibility = evaluateCancellationEligibility(
        freshOrder,
        freshPaymentLookup,
        sessionUserId,
        {
          hasUnresolvedPaymentAttempt: localPaymentAttempt,
          hasUnresolvedCancellation: localCancelUnresolved,
        },
      );

      if (!eligibility.eligible) {
        if (freshOrder.orderStatus === 'CANCELLED') {
          this.clearUnresolvedMarker(sessionUserId, orderId);
          const derived = deriveCancelledOrderState(freshOrder);
          return {
            state: derived.state,
            ok: false,
            order: freshOrder,
            paymentLookup: freshPaymentLookup,
            message: 'This order was already cancelled.',
          };
        }
        return {
          state: eligibility.requiresLookupRefresh ? 'unavailable' : 'blocked',
          ok: false,
          order: freshOrder,
          paymentLookup: freshPaymentLookup,
          message: eligibility.blockingReason ?? 'Order is no longer eligible for self-cancellation.',
        };
      }

      // 2. Recheck authenticated session & route immediately before persisting recovery state and dispatching
      if (isAborted()) {
        return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session or route changed.' };
      }

      // 3. Persist minimal unresolved cancellation marker BEFORE dispatching PUT /cancel (fail closed if storage fails)
      const savedMarker = this.saveUnresolvedMarker(
        sessionUserId,
        orderId,
        freshOrder.orderNumber || options?.fallbackOrderNumber || `Order #${orderId}`,
      );
      if (!savedMarker) {
        return {
          state: 'blocked',
          ok: false,
          order: freshOrder,
          paymentLookup: freshPaymentLookup,
          message:
            'Unable to store safe cancellation recovery data in this browser session. Order cancellation was not sent.',
        };
      }

      if (isAborted()) {
        this.clearUnresolvedMarker(sessionUserId, orderId);
        return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session or route changed.' };
      }

      // 4. Dispatch ONE controlled cancellation request (never retries automatically)
      const cancelledOrder = await firstValueFrom(this.orderApi.cancelOrder(orderId));
      if (isStaleSession()) {
        return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session changed.' };
      }
      if (cancelledOrder.customerId !== sessionUserId) {
        return {
          state: 'blocked',
          ok: false,
          order: null,
          paymentLookup: null,
          message: 'Cancelled order response failed customer ownership verification.',
        };
      }

      // 5. Fetch current authoritative state after cancellation commit
      let verifiedOrder = cancelledOrder;
      try {
        const postFetch = await firstValueFrom(this.orderApi.getOrderById(orderId));
        if (
          !isStaleSession() &&
          postFetch.customerId === sessionUserId &&
          postFetch.orderStatus === 'CANCELLED'
        ) {
          verifiedOrder = postFetch;
        }
      } catch {
        // Keep the authoritative PUT /cancel OrderDto if immediate post-read hit a transient error.
      }

      if (verifiedOrder.orderStatus === 'CANCELLED') {
        this.clearUnresolvedMarker(sessionUserId, orderId);
      }

      const derived = deriveCancelledOrderState(verifiedOrder);
      return {
        state: derived.state,
        ok: true,
        order: verifiedOrder,
        paymentLookup: freshPaymentLookup,
        message: derived.message,
      };
    } catch (err: unknown) {
      if (isStaleSession()) {
        return { state: 'blocked', ok: false, order: null, paymentLookup: null, message: 'Session changed.' };
      }

      const apiErr = err instanceof ApiError ? err : null;
      const isKnownStateConflict =
        apiErr !== null &&
        apiErr.status === 409 &&
        apiErr.errorCode !== null &&
        DEFINITE_CANCELLATION_CONFLICT_CODES.has(apiErr.errorCode);

      if (!hadPriorUnresolvedMarker && !isUncertainCancellationError(err) && isKnownStateConflict) {
        try {
          const reconciled = await firstValueFrom(this.orderApi.getOrderById(orderId));
          const reconciledPayment = await firstValueFrom(
            this.paymentApi.lookupPaymentByOrderId(orderId),
          );
          if (!isStaleSession() && reconciled.customerId === sessionUserId) {
            if (reconciled.orderStatus === 'CANCELLED') {
              this.clearUnresolvedMarker(sessionUserId, orderId);
              const derived = deriveCancelledOrderState(reconciled);
              return {
                state: derived.state,
                ok: true,
                order: reconciled,
                paymentLookup: reconciledPayment,
                message: 'Order cancellation was already recorded.',
              };
            }
            const conflictExplained =
              reconciled.orderStatus !== 'PENDING' ||
              reconciled.paymentStatus !== 'PENDING' ||
              reconciled.paymentClaimStatus !== 'NONE' ||
              reconciled.inventoryStatus === 'CONFIRMED' ||
              reconciled.inventoryStatus === 'PARTIALLY_CONFIRMED';

            if (conflictExplained) {
              this.clearUnresolvedMarker(sessionUserId, orderId);
              return {
                state: 'blocked',
                ok: false,
                order: reconciled,
                paymentLookup: reconciledPayment,
                message:
                  apiErr.message ??
                  'Order state changed and cancellation could not be completed.',
              };
            }
          }
        } catch {
          // Fall through with unresolved protection preserved if authoritative follow-up fails
        }
      }

      // Ambiguous timeout / network interruption / 5xx / unexplained 4xx / prior unresolved marker:
      // preserve unresolved marker & read-only protection, never resend!
      return {
        state: 'cancellation-unconfirmed',
        ok: false,
        order: null,
        paymentLookup: null,
        message:
          apiErr?.status === 503
            ? 'Order cancellation outcome could not be confirmed because the service was temporarily unavailable. Refresh order status before taking any further action.'
            : isKnownStateConflict
              ? `${apiErr.message} Authoritative confirmation did not establish final order status; order and payment remain protected.`
              : apiErr && !isUncertainCancellationError(err)
                ? `${apiErr.message} Previous cancellation uncertainty remains active; refresh status to verify authoritative order state.`
                : 'Connection was interrupted before cancellation could be confirmed. Refresh order status to verify whether the order was cancelled.',
      };
    } finally {
      this.inFlightOrderIds.delete(orderId);
    }
  }

  private saveUnresolvedMarker(customerId: number, orderId: number, orderNumber: string): boolean {
    const registry = this.readMarkerRegistry();
    if (registry.corrupted) {
      return false;
    }
    const now = Date.now();
    const marker: CancellationUnresolvedMarker = {
      version: 1,
      customerId,
      orderId,
      orderNumber,
      recordedAt: now,
      expiresAt: now + CANCELLATION_MARKER_TTL_MS,
    };
    const nextEntries = [
      marker,
      ...registry.entries.filter(
        (entry) => !(entry.customerId === customerId && entry.orderId === orderId),
      ),
    ].slice(0, MAX_STORED_MARKERS);
    try {
      return this.storage.setItem(
        CANCELLATION_UNRESOLVED_KEY,
        JSON.stringify({ version: 2, entries: nextEntries }),
      );
    } catch {
      return false;
    }
  }

  private readMarkerRegistry(): ParsedRegistryResult {
    const raw = this.storage.getItem(CANCELLATION_UNRESOLVED_KEY);
    if (!raw) {
      return { entries: [], corrupted: false };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { entries: [], corrupted: true };
    }
    if (!parsed || typeof parsed !== 'object') {
      return { entries: [], corrupted: true };
    }
    const obj = parsed as { version?: unknown; entries?: unknown };
    if (obj.version === 2) {
      if (!Array.isArray(obj.entries)) {
        return { entries: [], corrupted: true };
      }
      const validEntries: CancellationUnresolvedMarker[] = [];
      for (const item of obj.entries) {
        if (!isValidMarkerEntry(item)) {
          return { entries: [], corrupted: true };
        }
        validEntries.push(item);
      }
      return { entries: validEntries, corrupted: false };
    }
    if (isValidMarkerEntry(parsed)) {
      return { entries: [parsed], corrupted: false };
    }
    return { entries: [], corrupted: true };
  }
}
