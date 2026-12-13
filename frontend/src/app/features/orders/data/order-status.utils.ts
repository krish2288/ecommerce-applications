import { CheckoutLineItem, CheckoutPricingEstimate } from '../../checkout/data/checkout.model';
import { toCentsHalfUp } from '../../checkout/data/checkout-pricing.utils';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderItemReservationStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  OrderDto,
  OrderInventoryStatus,
  OrderItemDto,
  OrderItemReservationStatus,
  OrderPaymentStatus,
  OrderStatus,
  PAYMENT_ELIGIBLE_INVENTORY_STATUSES,
  PAYMENT_ELIGIBLE_ORDER_STATUSES,
  PAYMENT_ELIGIBLE_PAYMENT_STATUSES,
  SELF_CANCEL_ELIGIBLE_INVENTORY_STATUSES,
  SELF_CANCEL_ELIGIBLE_ORDER_STATUSES,
  SELF_CANCEL_ELIGIBLE_PAYMENT_CLAIM_STATUSES,
  SELF_CANCEL_ELIGIBLE_PAYMENT_STATUSES,
  SELF_CANCEL_ELIGIBLE_RECONCILIATION_STATUSES,
} from './order.model';

export interface ReviewedOrderLineSnapshot {
  readonly productId: number;
  readonly sku: string;
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
}

export interface ReviewedTotalsSnapshotCents {
  readonly totalItems: number;
  readonly itemsSubtotalCents: number;
  readonly shippingCents: number;
  readonly taxCents: number;
  readonly finalAmountCents: number;
}

export interface OrderDiscrepancyLine {
  readonly productId: number;
  readonly name: string;
  readonly kind: 'missing-in-order' | 'unexpected-in-order' | 'quantity-changed' | 'price-changed';
  readonly reviewedQuantity: number | null;
  readonly actualQuantity: number | null;
  readonly reviewedUnitPriceCents: number | null;
  readonly actualUnitPriceCents: number | null;
}

export interface OrderComparisonResult {
  readonly hasItemDiscrepancy: boolean;
  readonly hasAmountChanged: boolean;
  readonly reviewedFinalCents: number;
  readonly actualFinalCents: number | null;
  readonly amountDeltaCents: number | null;
  readonly lineDifferences: readonly OrderDiscrepancyLine[];
}

export interface PaymentEligibilityResult {
  readonly eligible: boolean;
  readonly blockingReason: string | null;
}

function consolidateAuthoritativeItems(
  items: readonly OrderItemDto[],
): Map<number, { name: string; quantity: number; unitPriceCents: number | null }> {
  const map = new Map<number, { name: string; quantity: number; unitPriceCents: number | null }>();
  for (const item of items) {
    const unitCents = toCentsHalfUp(item.unitPrice);
    const existing = map.get(item.productId);
    if (!existing) {
      map.set(item.productId, {
        name: item.productName,
        quantity: item.quantity,
        unitPriceCents: unitCents,
      });
    } else {
      map.set(item.productId, {
        name: existing.name,
        quantity: existing.quantity + item.quantity,
        unitPriceCents: existing.unitPriceCents === unitCents ? unitCents : null,
      });
    }
  }
  return map;
}

export function buildReviewedLineSnapshots(
  lines: readonly CheckoutLineItem[],
): readonly ReviewedOrderLineSnapshot[] {
  const map = new Map<number, ReviewedOrderLineSnapshot>();
  for (const line of lines) {
    const unitCents = toCentsHalfUp(line.currentUnitPrice) ?? 0;
    const prev = map.get(line.productId);
    if (!prev) {
      map.set(line.productId, {
        productId: line.productId,
        sku: line.sku,
        name: line.name,
        quantity: line.quantity,
        unitPriceCents: unitCents,
      });
    } else {
      map.set(line.productId, {
        ...prev,
        quantity: prev.quantity + line.quantity,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.productId - b.productId);
}

export function buildReviewedTotalsSnapshot(
  estimate: CheckoutPricingEstimate,
): ReviewedTotalsSnapshotCents {
  return {
    totalItems: estimate.totalItems,
    itemsSubtotalCents: Math.round(estimate.itemsSubtotal * 100),
    shippingCents: Math.round(estimate.estimatedShipping * 100),
    taxCents: Math.round(estimate.estimatedTax * 100),
    finalAmountCents: Math.round(estimate.estimatedTotal * 100),
  };
}

/**
 * Compares the customer's pre-submission snapshot against the authoritative created `OrderDTO`
 * using exact integer USD cents (`HALF_UP`), flagging item/quantity drift separately from
 * price or charge adjustments.
 */
export function compareReviewedVsAuthoritativeOrder(
  reviewedLines: readonly ReviewedOrderLineSnapshot[],
  reviewedTotals: ReviewedTotalsSnapshotCents,
  authoritative: OrderDto,
): OrderComparisonResult {
  const actualMap = consolidateAuthoritativeItems(authoritative.items);
  const reviewedMap = new Map(reviewedLines.map((r) => [r.productId, r]));
  const diffs: OrderDiscrepancyLine[] = [];
  let hasItemDiscrepancy = false;

  for (const rev of reviewedLines) {
    const act = actualMap.get(rev.productId);
    if (!act) {
      hasItemDiscrepancy = true;
      diffs.push({
        productId: rev.productId,
        name: rev.name,
        kind: 'missing-in-order',
        reviewedQuantity: rev.quantity,
        actualQuantity: null,
        reviewedUnitPriceCents: rev.unitPriceCents,
        actualUnitPriceCents: null,
      });
      continue;
    }

    if (act.quantity !== rev.quantity) {
      hasItemDiscrepancy = true;
      diffs.push({
        productId: rev.productId,
        name: act.name,
        kind: 'quantity-changed',
        reviewedQuantity: rev.quantity,
        actualQuantity: act.quantity,
        reviewedUnitPriceCents: rev.unitPriceCents,
        actualUnitPriceCents: act.unitPriceCents,
      });
    } else if (act.unitPriceCents !== rev.unitPriceCents) {
      diffs.push({
        productId: rev.productId,
        name: act.name,
        kind: 'price-changed',
        reviewedQuantity: rev.quantity,
        actualQuantity: act.quantity,
        reviewedUnitPriceCents: rev.unitPriceCents,
        actualUnitPriceCents: act.unitPriceCents,
      });
    }
  }

  for (const [productId, act] of actualMap.entries()) {
    if (!reviewedMap.has(productId)) {
      hasItemDiscrepancy = true;
      diffs.push({
        productId,
        name: act.name,
        kind: 'unexpected-in-order',
        reviewedQuantity: null,
        actualQuantity: act.quantity,
        reviewedUnitPriceCents: null,
        actualUnitPriceCents: act.unitPriceCents,
      });
    }
  }

  const actualFinalCents = toCentsHalfUp(authoritative.finalAmount);
  const actualSubtotalCents = toCentsHalfUp(authoritative.totalAmount);
  const actualTaxCents = toCentsHalfUp(authoritative.taxAmount);
  const actualShippingCents = toCentsHalfUpOrZero(authoritative.shippingAmount);

  const hasAmountChanged =
    actualFinalCents === null ||
    actualFinalCents !== reviewedTotals.finalAmountCents ||
    actualSubtotalCents !== reviewedTotals.itemsSubtotalCents ||
    actualTaxCents !== reviewedTotals.taxCents ||
    actualShippingCents !== reviewedTotals.shippingCents;

  return {
    hasItemDiscrepancy,
    hasAmountChanged,
    reviewedFinalCents: reviewedTotals.finalAmountCents,
    actualFinalCents,
    amountDeltaCents:
      actualFinalCents !== null ? actualFinalCents - reviewedTotals.finalAmountCents : null,
    lineDifferences: diffs,
  };
}

function toCentsHalfUpOrZero(value: number): number | null {
  if (Number.isFinite(value) && value === 0) {
    return 0;
  }
  return toCentsHalfUp(value);
}

/**
 * Evaluates authoritative payment eligibility using strict allowlists aligned with
 * `PaymentService.validateOrderEligibility` (`PENDING` order status, unpaid `PENDING`/`FAILED`
 * payment status, `RESERVED` inventory, positive finite `finalAmount`, verified customer
 * owner, no item discrepancy, and explicit confirmation of price changes or missing checkout baseline).
 */
export function evaluatePaymentEligibility(
  order: OrderDto,
  expectedCustomerId: number | null,
  options?: {
    readonly comparisonStatus?: 'matched' | 'amount-changed' | 'item-discrepancy' | 'baseline-unavailable';
    readonly hasItemDiscrepancy?: boolean;
    readonly hasAmountChanged?: boolean;
    readonly amountChangeAcknowledged?: boolean;
    readonly baselineMissing?: boolean;
    readonly baselineReviewConfirmed?: boolean;
  },
): PaymentEligibilityResult {
  if (
    expectedCustomerId === null ||
    !Number.isSafeInteger(expectedCustomerId) ||
    expectedCustomerId < 1 ||
    order.customerId !== expectedCustomerId
  ) {
    return { eligible: false, blockingReason: 'Order ownership cannot be verified for this session.' };
  }
  if (typeof order.finalAmount !== 'number' || !Number.isFinite(order.finalAmount) || order.finalAmount <= 0) {
    return { eligible: false, blockingReason: 'Order total is invalid for payment.' };
  }
  if (
    !isKnownOrderStatus(order.orderStatus) ||
    !isKnownOrderPaymentStatus(order.paymentStatus) ||
    !isKnownOrderInventoryStatus(order.inventoryStatus) ||
    !isKnownOrderPaymentClaimStatus(order.paymentClaimStatus) ||
    !isKnownOrderReconciliationStatus(order.reconciliationStatus)
  ) {
    return {
      eligible: false,
      blockingReason: 'Order synchronization details are incomplete or unrecognized. Refresh status before continuing.',
    };
  }
  if (order.reconciliationStatus !== 'NONE') {
    return {
      eligible: false,
      blockingReason: 'Order inventory reconciliation is required before payment can continue.',
    };
  }
  if (order.paymentClaimStatus === 'ACTIVE') {
    return {
      eligible: false,
      blockingReason: 'Another payment attempt is currently active for this order.',
    };
  }
  if (order.paymentClaimStatus === 'UNKNOWN') {
    return {
      eligible: false,
      blockingReason: 'Previous payment outcome is unconfirmed; reconcile before paying again.',
    };
  }
  if (order.paymentClaimStatus === 'FAILED') {
    return {
      eligible: false,
      blockingReason: 'Payment failed for this order; start a new checkout order to pay again.',
    };
  }
  if (order.paymentClaimStatus === 'COMPLETED') {
    return {
      eligible: false,
      blockingReason: 'Payment has already been completed for this order.',
    };
  }
  if (!PAYMENT_ELIGIBLE_ORDER_STATUSES.has(order.orderStatus)) {
    if (order.orderStatus === 'CANCELLED') {
      return { eligible: false, blockingReason: 'This order has been cancelled.' };
    }
    if (order.orderStatus === 'FAILED') {
      return {
        eligible: false,
        blockingReason: order.failureReason ?? 'Order preparation failed and cannot proceed to payment.',
      };
    }
    return {
      eligible: false,
      blockingReason: `Orders in status ${describeOrderStatus(order.orderStatus)} cannot start payment.`,
    };
  }
  if (!PAYMENT_ELIGIBLE_PAYMENT_STATUSES.has(order.paymentStatus)) {
    if (order.paymentStatus === 'COMPLETED') {
      return { eligible: false, blockingReason: 'Payment has already been completed for this order.' };
    }
    if (order.paymentStatus === 'FAILED') {
      return {
        eligible: false,
        blockingReason: 'Payment failed for this order; start a new checkout order to pay again.',
      };
    }
    if (order.paymentStatus === 'REFUNDED') {
      return { eligible: false, blockingReason: 'This order has been refunded.' };
    }
    return {
      eligible: false,
      blockingReason: `Orders in payment status ${describePaymentStatus(order.paymentStatus)} cannot start payment.`,
    };
  }
  if (!PAYMENT_ELIGIBLE_INVENTORY_STATUSES.has(order.inventoryStatus)) {
    return {
      eligible: false,
      blockingReason: 'Payment unlocks once inventory reservation is confirmed for every item.',
    };
  }

  const itemDiscrepancy =
    options?.hasItemDiscrepancy === true || options?.comparisonStatus === 'item-discrepancy';
  if (itemDiscrepancy) {
    return {
      eligible: false,
      blockingReason:
        'Ordered items or quantities differ from your checkout review. Inspect the discrepancy before continuing.',
    };
  }

  const missingBaseline =
    options?.baselineMissing === true || options?.comparisonStatus === 'baseline-unavailable';
  if (missingBaseline && !options?.baselineReviewConfirmed) {
    return {
      eligible: false,
      blockingReason:
        'Original checkout comparison snapshot is unavailable in this session. Review and confirm the authoritative items and total before continuing to payment.',
    };
  }

  const amountChanged =
    options?.hasAmountChanged === true || options?.comparisonStatus === 'amount-changed';
  if (amountChanged && !options?.amountChangeAcknowledged) {
    return {
      eligible: false,
      blockingReason: 'Acknowledge the updated authoritative order total before continuing to payment.',
    };
  }

  return { eligible: true, blockingReason: null };
}

/**
 * Self-cancellation is permitted strictly under verified allowlists for owned, unpaid
 * orders remaining in `PENDING` state (`PENDING` or retryable `FAILED` payment statuses).
 * Any unknown or unsupported status rejects cancellation cleanly.
 */
export function isSelfCancelEligible(
  order: OrderDto,
  expectedCustomerId: number | null,
): boolean {
  if (
    expectedCustomerId === null ||
    !Number.isSafeInteger(expectedCustomerId) ||
    expectedCustomerId < 1 ||
    order.customerId !== expectedCustomerId
  ) {
    return false;
  }
  if (
    !isKnownOrderStatus(order.orderStatus) ||
    !isKnownOrderPaymentStatus(order.paymentStatus) ||
    !isKnownOrderInventoryStatus(order.inventoryStatus) ||
    !isKnownOrderPaymentClaimStatus(order.paymentClaimStatus) ||
    !isKnownOrderReconciliationStatus(order.reconciliationStatus)
  ) {
    return false;
  }
  return (
    SELF_CANCEL_ELIGIBLE_ORDER_STATUSES.has(order.orderStatus) &&
    SELF_CANCEL_ELIGIBLE_PAYMENT_STATUSES.has(order.paymentStatus) &&
    SELF_CANCEL_ELIGIBLE_INVENTORY_STATUSES.has(order.inventoryStatus) &&
    SELF_CANCEL_ELIGIBLE_PAYMENT_CLAIM_STATUSES.has(order.paymentClaimStatus) &&
    SELF_CANCEL_ELIGIBLE_RECONCILIATION_STATUSES.has(order.reconciliationStatus)
  );
}

export function describeOrderStatus(status: OrderStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Pending Confirmation';
    case 'CONFIRMED':
      return 'Confirmed';
    case 'PROCESSING':
      return 'Processing';
    case 'SHIPPED':
      return 'Shipped';
    case 'OUT_FOR_DELIVERY':
      return 'Out for Delivery';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
    case 'FAILED':
      return 'Failed';
    default:
      return 'Status Unrecognized';
  }
}

export function describePaymentStatus(status: OrderPaymentStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Awaiting Payment';
    case 'COMPLETED':
      return 'Paid';
    case 'FAILED':
      return 'Payment Failed';
    case 'REFUNDED':
      return 'Refunded';
    default:
      return 'Status Unrecognized';
  }
}

export function describeInventoryStatus(status: OrderInventoryStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Awaiting Stock Reservation';
    case 'RESERVED':
      return 'Stock Reserved';
    case 'PARTIALLY_RESERVED':
      return 'Partially Reserved';
    case 'PARTIALLY_CONFIRMED':
      return 'Partially Deducted';
    case 'CONFIRMED':
      return 'Stock Deducted';
    case 'FAILED':
      return 'Stock Unavailable';
    case 'RELEASED':
      return 'Reservation Released';
    default:
      return 'Status Unrecognized';
  }
}

export function describeItemReservationStatus(status: OrderItemReservationStatus): string {
  if (!isKnownOrderItemReservationStatus(status)) {
    return 'Status Pending';
  }
  switch (status) {
    case 'PENDING':
      return 'Reserving';
    case 'RESERVED':
      return 'Reserved';
    case 'FAILED':
      return 'Unavailable';
    case 'RELEASED':
      return 'Released';
    case 'CONFIRMED':
      return 'Confirmed';
  }
}
