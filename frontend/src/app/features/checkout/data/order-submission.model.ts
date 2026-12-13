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

export interface AuthoritativeOrderView {
  readonly order: OrderDto;
  readonly comparison: OrderComparisonResult | null;
  readonly paymentEligibility: PaymentEligibilityResult;
  readonly amountChangeAcknowledged: boolean;
  readonly pollingOutcome: 'idle' | 'active' | 'terminal' | 'timed-out' | 'status-unavailable';
  readonly reservationStatusMessage: string | null;
}
