import { IconName } from '../../../shared/ui/icon/icon';
import { toCentsHalfUp } from '../../checkout/data/checkout-pricing.utils';
import { AuthoritativeOrderView } from '../../checkout/data/order-submission.model';
import { OrderDto } from '../../orders/data/order.model';
import {
  isKnownPaymentRecordStatus,
  PaymentDto,
  PaymentEventDispatchStatus,
  PaymentLookupOutcome,
  PaymentRecordStatus,
  SupportedPaymentMethod,
} from './payment.model';

export interface SupportedPaymentMethodMeta {
  readonly value: SupportedPaymentMethod;
  readonly label: string;
  readonly description: string;
  readonly icon: IconName;
}

export const SUPPORTED_PAYMENT_METHOD_OPTIONS: readonly SupportedPaymentMethodMeta[] = [
  {
    value: 'CARD',
    label: 'Debit or Credit Card',
    description:
      'Instant simulated card authorization in development mode — no real card numbers or CVV are collected.',
    icon: 'credit-card',
  },
  {
    value: 'UPI',
    label: 'Unified Payments Interface (UPI)',
    description:
      'Instant simulated UPI settlement in development mode — no VPA handle or UPI PIN is collected.',
    icon: 'smartphone',
  },
  {
    value: 'NET_BANKING',
    label: 'Online Bank Transfer',
    description:
      'Simulated domestic bank transfer in development mode — no banking credentials or OTPs are collected.',
    icon: 'landmark',
  },
];

export type CombinedPaymentGateKind =
  | 'eligible-ready'
  | 'requires-order-review'
  | 'order-ineligible'
  | 'existing-completed'
  | 'existing-in-progress'
  | 'existing-failed'
  | 'existing-unknown'
  | 'existing-refund'
  | 'inconsistent'
  | 'unsupported-status'
  | 'lookup-unavailable'
  | 'forbidden';

export interface CombinedPaymentGateState {
  readonly kind: CombinedPaymentGateKind;
  readonly headline: string;
  readonly message: string;
  readonly canInitiateInFuturePhase: boolean;
  readonly blockingReason: string | null;
}

export interface PaymentConsistencyResult {
  readonly consistent: boolean;
  readonly blockingReason: string | null;
}

const REFUND_PAYMENT_STATUSES = new Set<PaymentRecordStatus>([
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'REFUND_FAILED',
]);

const IN_PROGRESS_PAYMENT_STATUSES = new Set<PaymentRecordStatus>([
  'INITIATED',
  'PENDING',
  'PROCESSING',
]);

export function validateExistingPaymentConsistency(
  payment: PaymentDto,
  order: OrderDto,
  expectedCustomerId: number | null,
): PaymentConsistencyResult {
  if (
    expectedCustomerId === null ||
    !Number.isSafeInteger(expectedCustomerId) ||
    expectedCustomerId < 1 ||
    payment.customerId !== expectedCustomerId ||
    order.customerId !== expectedCustomerId
  ) {
    return {
      consistent: false,
      blockingReason: 'Payment ownership cannot be verified for this account session.',
    };
  }
  if (payment.orderId !== order.id) {
    return {
      consistent: false,
      blockingReason: 'Payment record order identifier does not match the current order.',
    };
  }
  if (!isKnownPaymentRecordStatus(payment.status)) {
    return {
      consistent: false,
      blockingReason: 'Unrecognized payment status received from Payment Service.',
    };
  }
  if ((payment.currency ?? '').trim().toUpperCase() !== 'USD') {
    return {
      consistent: false,
      blockingReason: `Unsupported payment currency (${payment.currency || 'unknown'}) detected; USD is required.`,
    };
  }
  const paymentCents = toCentsHalfUp(payment.amount);
  const orderCents = toCentsHalfUp(order.finalAmount);
  if (paymentCents === null || orderCents === null || paymentCents !== orderCents) {
    return {
      consistent: false,
      blockingReason:
        'Existing payment amount does not match the authoritative order total. Payment actions are blocked.',
    };
  }
  return { consistent: true, blockingReason: null };
}

/**
 * Derives the combined pre-payment gate across authoritative Order state (`OrderDTO`),
 * session comparison integrity (`AuthoritativeOrderView`), and live `Payment Service`
 * lookup state. Never treats missing payment lookup availability as permission to pay.
 */
export function deriveCombinedPaymentGateState(
  orderView: AuthoritativeOrderView,
  paymentLookup: PaymentLookupOutcome,
  expectedCustomerId: number | null,
): CombinedPaymentGateState {
  const order = orderView.order;

  if (paymentLookup.kind === 'forbidden') {
    return {
      kind: 'forbidden',
      headline: 'Payment Access Restricted',
      message: paymentLookup.message,
      canInitiateInFuturePhase: false,
      blockingReason: paymentLookup.message,
    };
  }

  if (paymentLookup.kind === 'unavailable') {
    return {
      kind: 'lookup-unavailable',
      headline: 'Payment Service Temporarily Unavailable',
      message:
        'We could not verify whether a payment already exists for this order. Retry checking payment status before continuing.',
      canInitiateInFuturePhase: false,
      blockingReason: paymentLookup.message,
    };
  }

  if (paymentLookup.kind === 'found') {
    const payment = paymentLookup.payment;
    if (!isKnownPaymentRecordStatus(payment.status)) {
      return {
        kind: 'unsupported-status',
        headline: 'Unsupported Payment Status',
        message:
          'Payment Service returned an unrecognized status for this order. Refresh status before taking any action.',
        canInitiateInFuturePhase: false,
        blockingReason: 'Unrecognized Payment Service status.',
      };
    }

    const consistency = validateExistingPaymentConsistency(payment, order, expectedCustomerId);
    if (!consistency.consistent) {
      return {
        kind: 'inconsistent',
        headline: 'Order & Payment Consistency Check Failed',
        message: consistency.blockingReason ?? 'Order and payment totals or identifiers differ.',
        canInitiateInFuturePhase: false,
        blockingReason: consistency.blockingReason,
      };
    }

    if (payment.status === 'COMPLETED') {
      const dispatchNote =
        payment.eventDispatchStatus === 'FAILED' || payment.eventDispatchStatus === 'PENDING'
          ? ' Your payment succeeded in Payment Service; order confirmation event synchronization is pending.'
          : order.orderStatus === 'PENDING'
            ? ' Payment Service confirms settlement; Order Service confirmation is still syncing.'
            : ' Both Payment Service settlement and Order Service confirmation are recorded.';
      return {
        kind: 'existing-completed',
        headline: 'Payment Already Completed',
        message: `Payment ${payment.paymentReference} is marked Completed.${dispatchNote} Do not pay again.`,
        canInitiateInFuturePhase: false,
        blockingReason: 'Payment has already been completed for this order.',
      };
    }

    if (payment.status === 'UNKNOWN') {
      return {
        kind: 'existing-unknown',
        headline: 'Previous Payment Outcome Unconfirmed',
        message:
          payment.failureReason ??
          'An earlier payment attempt left an UNKNOWN outcome in Payment Service. Any new payment attempt is blocked pending reconciliation.',
        canInitiateInFuturePhase: false,
        blockingReason: 'Previous payment outcome is UNKNOWN.',
      };
    }

    if (IN_PROGRESS_PAYMENT_STATUSES.has(payment.status)) {
      return {
        kind: 'existing-in-progress',
        headline: 'Payment Attempt Already In Progress',
        message: `Payment ${payment.paymentReference} is currently ${describePaymentGatewayStatus(payment.status)}. Wait for it to settle and refresh status.`,
        canInitiateInFuturePhase: false,
        blockingReason: 'A payment attempt is already active for this order.',
      };
    }

    if (REFUND_PAYMENT_STATUSES.has(payment.status)) {
      return {
        kind: 'existing-refund',
        headline: `Payment ${describePaymentGatewayStatus(payment.status)}`,
        message: `Payment ${payment.paymentReference} reflects refund activity (${describePaymentGatewayStatus(payment.status)}). New payment creation is disabled.`,
        canInitiateInFuturePhase: false,
        blockingReason: `Order payment is in refund status (${payment.status}).`,
      };
    }

    if (payment.status === 'FAILED') {
      return {
        kind: 'existing-failed',
        headline: 'Previous Payment Attempt Failed',
        message:
          payment.failureReason ??
          'The previous payment attempt did not succeed. Review the order status and inventory availability carefully before future retry support in Phase 9.9.2.',
        canInitiateInFuturePhase: false,
        blockingReason:
          'An existing FAILED payment record is attached to this order. Automatic retry is deferred to Phase 9.9.2.',
      };
    }
  }

  // paymentLookup.kind === 'not-found' -> enforce authoritative order & comparison gates
  if (orderView.paymentEligibility.eligible) {
    return {
      kind: 'eligible-ready',
      headline: 'Ready for Simulated Payment Selection',
      message:
        'Order ownership, stock reservation, and authoritative USD totals are verified with no prior payment record.',
      canInitiateInFuturePhase: true,
      blockingReason: null,
    };
  }

  const needsCustomerReview =
    order.orderStatus === 'PENDING' &&
    order.inventoryStatus === 'RESERVED' &&
    !orderView.comparison?.hasItemDiscrepancy &&
    ((orderView.comparisonMissing && !orderView.baselineReviewConfirmed) ||
      (orderView.comparison?.hasAmountChanged === true && !orderView.amountChangeAcknowledged));

  if (needsCustomerReview) {
    return {
      kind: 'requires-order-review',
      headline: 'Order Review Confirmation Required',
      message:
        orderView.paymentEligibility.blockingReason ??
        'Return to Order Review to inspect and confirm the authoritative items and payable total before payment.',
      canInitiateInFuturePhase: false,
      blockingReason: orderView.paymentEligibility.blockingReason,
    };
  }

  return {
    kind: 'order-ineligible',
    headline: 'Order Is Not Eligible for Payment',
    message:
      orderView.paymentEligibility.blockingReason ??
      'This order cannot begin payment in its current status.',
    canInitiateInFuturePhase: false,
    blockingReason: orderView.paymentEligibility.blockingReason,
  };
}

export function describePaymentGatewayStatus(status: PaymentRecordStatus): string {
  switch (status) {
    case 'INITIATED':
      return 'Initiated';
    case 'PENDING':
      return 'Pending';
    case 'PROCESSING':
      return 'Processing';
    case 'COMPLETED':
      return 'Completed';
    case 'FAILED':
      return 'Failed';
    case 'UNKNOWN':
      return 'Outcome Unconfirmed (Unknown)';
    case 'REFUND_PENDING':
      return 'Refund Pending';
    case 'PARTIALLY_REFUNDED':
      return 'Partially Refunded';
    case 'REFUNDED':
      return 'Refunded';
    case 'REFUND_FAILED':
      return 'Refund Failed';
    default:
      return 'Unsupported Status';
  }
}

export function describeEventDispatchStatus(
  status: PaymentEventDispatchStatus | null | undefined,
): string {
  switch (status) {
    case 'SENT':
      return 'Order Event Delivered';
    case 'PENDING':
      return 'Order Event Pending';
    case 'FAILED':
      return 'Order Event Dispatch Failed';
    case 'NOT_REQUIRED':
      return 'Event Not Required';
    default:
      return 'Event Status Unrecognized';
  }
}
