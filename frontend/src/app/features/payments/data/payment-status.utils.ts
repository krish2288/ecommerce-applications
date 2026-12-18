import { SUPPORTED_LEDGER_CURRENCIES } from '../../../core/utils/monetary.utils';
import { IconName } from '../../../shared/ui/icon/icon';
import { toCentsHalfUp } from '../../checkout/data/checkout-pricing.utils';
import { AuthoritativeOrderView } from '../../checkout/data/order-submission.model';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  OrderDto,
} from '../../orders/data/order.model';
import {
  isAbandonedPreClaimPayment,
  isKnownEventDispatchStatus,
  isKnownPaymentRecordStatus,
  PaymentDto,
  PaymentEventDispatchStatus,
  PaymentLookupOutcome,
  PaymentRecordStatus,
  SupportedPaymentMethod,
} from './payment.model';
import { PaymentSubmissionState } from './payment-submission.model';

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
      'Instant simulated card authorization — no real card numbers or CVV are collected.',
    icon: 'credit-card',
  },
  {
    value: 'UPI',
    label: 'Unified Payments Interface (UPI)',
    description:
      'Instant simulated UPI settlement — no VPA handle or UPI PIN is collected.',
    icon: 'smartphone',
  },
  {
    value: 'NET_BANKING',
    label: 'Online Bank Transfer',
    description:
      'Simulated domestic bank transfer — no banking credentials or OTPs are collected.',
    icon: 'landmark',
  },
];

export type CombinedPaymentGateKind =
  | 'eligible-ready'
  | 'requires-order-review'
  | 'order-ineligible'
  | 'existing-completed'
  | 'existing-reconciliation-required'
  | 'existing-in-progress'
  | 'existing-abandoned'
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

const CONFIRMED_ORDER_LIFECYCLE_STATUSES = new Set([
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);

export function describePaymentMethodLabel(method: string | null | undefined): string {
  const found = SUPPORTED_PAYMENT_METHOD_OPTIONS.find((opt) => opt.value === method);
  if (found) {
    return found.label;
  }
  return method === 'CASH_ON_DELIVERY' ? 'Cash on Delivery (Unsupported)' : 'Simulated Payment';
}

export function isPaymentAndOrderFullySynchronized(
  order: OrderDto,
  payment: PaymentDto,
  expectedCustomerId?: number | null,
): boolean {
  if (
    expectedCustomerId !== undefined &&
    (expectedCustomerId === null ||
      !Number.isSafeInteger(expectedCustomerId) ||
      expectedCustomerId < 1 ||
      order.customerId !== expectedCustomerId ||
      payment.customerId !== expectedCustomerId)
  ) {
    return false;
  }
  if (
    !Number.isSafeInteger(order.customerId) ||
    order.customerId < 1 ||
    payment.customerId !== order.customerId ||
    payment.orderId !== order.id
  ) {
    return false;
  }
  if (typeof payment.paymentReference !== 'string' || !payment.paymentReference.trim()) {
    return false;
  }
  const paymentCurrency = (payment.currency ?? '').trim().toUpperCase();
  const orderCurrency = (order.currency ?? '').trim().toUpperCase();
  if (!SUPPORTED_LEDGER_CURRENCIES.has(paymentCurrency)) {
    return false;
  }
  if (orderCurrency && orderCurrency !== paymentCurrency) {
    return false;
  }
  const paymentCents = toCentsHalfUp(payment.amount);
  const orderCents = toCentsHalfUp(order.finalAmount);
  if (paymentCents === null || orderCents === null || paymentCents <= 0 || paymentCents !== orderCents) {
    return false;
  }
  if ((payment.refundedAmount ?? 0) > 0 || (payment.refunds?.length ?? 0) > 0) {
    return false;
  }
  if (
    !isKnownOrderStatus(order.orderStatus) ||
    !isKnownOrderPaymentStatus(order.paymentStatus) ||
    !isKnownOrderPaymentClaimStatus(order.paymentClaimStatus) ||
    !isKnownOrderInventoryStatus(order.inventoryStatus) ||
    !isKnownOrderReconciliationStatus(order.reconciliationStatus)
  ) {
    return false;
  }
  return (
    payment.status === 'COMPLETED' &&
    order.paymentStatus === 'COMPLETED' &&
    order.paymentClaimStatus === 'COMPLETED' &&
    CONFIRMED_ORDER_LIFECYCLE_STATUSES.has(order.orderStatus) &&
    order.inventoryStatus === 'CONFIRMED' &&
    order.reconciliationStatus === 'NONE'
  );
}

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
  if (
    payment.eventDispatchStatus !== null &&
    payment.eventDispatchStatus !== undefined &&
    !isKnownEventDispatchStatus(payment.eventDispatchStatus)
  ) {
    return {
      consistent: false,
      blockingReason: 'Unrecognized event synchronization status received from Payment Service.',
    };
  }
  const paymentCurrency = (payment.currency ?? '').trim().toUpperCase();
  const orderCurrency = (order.currency ?? '').trim().toUpperCase();
  if (!SUPPORTED_LEDGER_CURRENCIES.has(paymentCurrency)) {
    return {
      consistent: false,
      blockingReason: `Unsupported payment currency (${payment.currency || 'unknown'}) detected.`,
    };
  }
  if (orderCurrency && orderCurrency !== paymentCurrency) {
    return {
      consistent: false,
      blockingReason: `Order currency (${orderCurrency}) does not match payment currency (${paymentCurrency}). Payment actions are blocked.`,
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
 * Maps an authoritative `(OrderDto, PaymentDto)` pair into the submission coordinator's
 * typed operational state (`PaymentSubmissionState`), never collapsing completed payment
 * with completed inventory confirmation.
 */
export function classifyOrderAndPaymentState(
  order: OrderDto,
  payment: PaymentDto,
  expectedCustomerId: number | null,
): PaymentSubmissionState {
  if (!isKnownPaymentRecordStatus(payment.status)) {
    return 'blocked';
  }
  const consistency = validateExistingPaymentConsistency(payment, order, expectedCustomerId);
  if (!consistency.consistent) {
    return 'blocked';
  }
  if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
    return 'reconciliation-required';
  }
  if (payment.status === 'UNKNOWN' || order.paymentClaimStatus === 'UNKNOWN') {
    return 'outcome-unknown';
  }
  if (isAbandonedPreClaimPayment(payment, order)) {
    return 'blocked';
  }
  if (payment.status === 'COMPLETED') {
    return isPaymentAndOrderFullySynchronized(order, payment, expectedCustomerId)
      ? 'payment-completed'
      : 'synchronization-pending';
  }
  if (payment.status === 'FAILED') {
    return 'definitive-failure';
  }
  if (IN_PROGRESS_PAYMENT_STATUSES.has(payment.status)) {
    return 'existing-in-progress';
  }
  if (REFUND_PAYMENT_STATUSES.has(payment.status)) {
    return 'blocked';
  }
  return 'blocked';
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
        'We could not verify whether a payment already exists for this order. Refresh status before taking any payment action.',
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

    if (
      payment.status === 'COMPLETED' &&
      order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED'
    ) {
      return {
        kind: 'existing-reconciliation-required',
        headline: 'Payment Recorded — Inventory Reconciliation Required',
        message: `Payment ${payment.paymentReference} succeeded, but final inventory allocation requires reconciliation. Do not attempt another payment.`,
        canInitiateInFuturePhase: false,
        blockingReason: 'Order requires inventory reconciliation; do not pay again.',
      };
    }

    if (payment.status === 'COMPLETED') {
      const fullySynced = isPaymentAndOrderFullySynchronized(order, payment, expectedCustomerId);
      const syncDetail = fullySynced
        ? 'Your payment, order confirmation, and inventory deduction are completely synchronized.'
        : payment.eventDispatchStatus === 'FAILED' || payment.eventDispatchStatus === 'PENDING'
          ? 'Your payment succeeded and order confirmation synchronization is in progress. Do not pay again.'
          : order.inventoryStatus === 'PARTIALLY_CONFIRMED'
            ? 'Your payment succeeded and remaining order inventory confirmation is finishing.'
            : 'Your payment succeeded and final order/inventory synchronization is completing.';
      return {
        kind: 'existing-completed',
        headline: fullySynced ? 'Simulated Payment Completed' : 'Payment Completed — Synchronizing Order',
        message: `Payment ${payment.paymentReference} is recorded as Completed. ${syncDetail}`,
        canInitiateInFuturePhase: false,
        blockingReason: 'Payment has already been completed for this order.',
      };
    }

    if (payment.status === 'UNKNOWN') {
      return {
        kind: 'existing-unknown',
        headline: 'Previous Payment Outcome Unconfirmed',
        message:
          "We couldn't confirm the outcome of your previous payment. Please check the payment status before attempting another purchase.",
        canInitiateInFuturePhase: false,
        blockingReason: 'Previous payment outcome is unconfirmed; new payments and cancellations are blocked.',
      };
    }

    if (isAbandonedPreClaimPayment(payment, order)) {
      return {
        kind: 'existing-abandoned',
        headline: 'Previous Checkout Attempt Cancelled',
        message:
          payment.failureReason ??
          'Your earlier payment attempt did not begin because this order is no longer active. No charge occurred.',
        canInitiateInFuturePhase: false,
        blockingReason: 'Order was closed before payment authorization; start a new checkout order.',
      };
    }

    if (IN_PROGRESS_PAYMENT_STATUSES.has(payment.status)) {
      return {
        kind: 'existing-in-progress',
        headline: 'Payment Attempt In Progress',
        message: `Payment ${payment.paymentReference} is currently ${describePaymentGatewayStatus(payment.status)}. Wait for it to settle and check payment status.`,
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
      const releaseConfirmed =
        order.orderStatus === 'FAILED' &&
        (order.inventoryStatus === 'RELEASED' || order.inventoryStatus === 'FAILED');
      return {
        kind: 'existing-failed',
        headline: 'Payment Did Not Succeed',
        message: releaseConfirmed
          ? 'This order cannot be charged again after a failed payment. Reserved stock has been released; start a new checkout order if you still want to purchase.'
          : 'This order cannot be charged again after a failed payment. Stock release synchronization is still in progress; refresh status shortly before starting a fresh checkout.',
        canInitiateInFuturePhase: false,
        blockingReason:
          'This order payment has failed permanently and cannot accept a replacement charge.',
      };
    }
  }

  // paymentLookup.kind === 'not-found' -> enforce authoritative order & comparison gates
  if (order.paymentClaimStatus === 'UNKNOWN') {
    return {
      kind: 'existing-unknown',
      headline: 'Previous Payment Outcome Unconfirmed',
      message:
        "We couldn't confirm the outcome of your previous payment. Please check the payment status before attempting another purchase.",
      canInitiateInFuturePhase: false,
      blockingReason: 'Order payment claim is unconfirmed; new payments are blocked.',
    };
  }

  if (order.paymentClaimStatus === 'ACTIVE') {
    return {
      kind: 'existing-in-progress',
      headline: 'Payment Attempt In Progress',
      message:
        'An active payment authorization lock is currently held on this order. Check status shortly rather than creating a new charge.',
      canInitiateInFuturePhase: false,
      blockingReason: 'An active payment claim is already held on this order.',
    };
  }

  if (orderView.paymentEligibility.eligible) {
    return {
      kind: 'eligible-ready',
      headline: 'Ready for Simulated Payment',
      message:
        'Order ownership, stock reservation, and authoritative INR totals are verified. No real money is charged in simulated mode.',
      canInitiateInFuturePhase: true,
      blockingReason: null,
    };
  }

  const needsCustomerReview =
    order.orderStatus === 'PENDING' &&
    order.inventoryStatus === 'RESERVED' &&
    order.paymentClaimStatus === 'NONE' &&
    order.reconciliationStatus === 'NONE' &&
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
    headline: 'Order Cannot Accept Payment',
    message:
      orderView.paymentEligibility.blockingReason ??
      'This order cannot begin payment in its current state.',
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
      return 'Outcome Unconfirmed';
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
      return 'Confirmed with Order Service';
    case 'PENDING':
      return 'Confirmation Sync Pending';
    case 'FAILED':
      return 'Awaiting Automatic Outbox Sync';
    case 'NOT_REQUIRED':
      return 'Synchronization Not Required';
    default:
      return 'Synchronization Status Unrecognized';
  }
}
