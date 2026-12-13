import { CheckoutSourceMode } from './checkout.model';
import {
  CreateOrderRequestDto,
  OrderDto,
} from '../../orders/data/order.model';
import {
  OrderComparisonResult,
  PaymentEligibilityResult,
  ReviewedOrderLineSnapshot,
  ReviewedTotalsSnapshotCents,
} from '../../orders/data/order-status.utils';

export type OrderSubmissionState =
  | 'idle'
  | 'validating'
  | 'ready'
  | 'submitting'
  | 'outcome-unknown'
  | 'outcome-expired'
  | 'recovering'
  | 'order-created'
  | 'reservation-pending'
  | 'reservation-partial'
  | 'reservation-confirmed'
  | 'reservation-failed'
  | 'reservation-status-unavailable'
  | 'payment-ready'
  | 'rejected'
  | 'cancelled';

export type AttemptPersistenceState =
  | 'submitting'
  | 'outcome-unknown'
  | 'order-created'
  | 'conflict'
  | 'cancelled';

export interface FrozenOrderSubmissionAttempt {
  readonly version: 1;
  readonly customerId: number;
  readonly sourceMode: CheckoutSourceMode;
  readonly idempotencyKey: string;
  readonly requestPayload: CreateOrderRequestDto;
  readonly reviewedLines: readonly ReviewedOrderLineSnapshot[];
  readonly reviewedEstimateCents: ReviewedTotalsSnapshotCents;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly attemptState: AttemptPersistenceState;
  readonly orderId: number | null;
  readonly orderNumber: string | null;
  readonly failureMessage: string | null;
}

/**
 * Scrubbed non-PII marker retained in tab sessionStorage if an unresolved submission
 * reaches its 30-minute TTL without resolving, preventing silent duplicate resubmissions
 * after shipping details and idempotency keys are wiped.
 */
export interface UnresolvedOutcomeMarker {
  readonly version: 1;
  readonly customerId: number;
  readonly sourceMode: CheckoutSourceMode;
  readonly itemCount: number;
  readonly finalAmountCents: number;
  readonly createdAt: number;
  readonly expiredAt: number;
}

/**
 * Customer-scoped, order-scoped non-PII comparison baseline preserved across refreshes
 * on `/checkout/order/:orderId` without retaining shipping address PII or raw UUID keys.
 */
export interface OrderReviewComparisonRecord {
  readonly version: 1;
  readonly customerId: number;
  readonly orderId: number;
  readonly orderNumber: string;
  readonly baselineMissing: boolean;
  readonly reviewedLines: readonly ReviewedOrderLineSnapshot[];
  readonly reviewedEstimateCents: ReviewedTotalsSnapshotCents | null;
  readonly amountChangeAcknowledged: boolean;
  readonly acknowledgedFinalCents: number | null;
  readonly baselineReviewConfirmed: boolean;
  readonly itemSignature: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface AuthoritativeOrderView {
  readonly order: OrderDto;
  readonly comparison: OrderComparisonResult | null;
  readonly comparisonMissing: boolean;
  readonly baselineReviewConfirmed: boolean;
  readonly paymentEligibility: PaymentEligibilityResult;
  readonly amountChangeAcknowledged: boolean;
  readonly pollingOutcome: 'idle' | 'active' | 'terminal' | 'timed-out' | 'status-unavailable';
  readonly reservationStatusMessage: string | null;
}

export interface PaymentHandoffCheckResult {
  readonly eligible: boolean;
  readonly blockingReason: string | null;
  readonly view: AuthoritativeOrderView | null;
  readonly errorStatus?: number | null;
}
