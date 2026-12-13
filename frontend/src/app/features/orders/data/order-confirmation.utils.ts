import { toCentsHalfUp } from '../../checkout/data/checkout-pricing.utils';
import {
  isAbandonedPreClaimPayment,
  isKnownPaymentRecordStatus,
  PaymentDto,
  PaymentLookupOutcome,
  PaymentRecordStatus,
} from '../../payments/data/payment.model';
import { PaymentDetailRefundSyncState } from '../../payments/data/payment-history.model';
import {
  hasUniqueRefunds,
  isValidRefundRecord,
  sumCompletedRefundCents,
  toNonNegativeCentsHalfUp,
} from '../../payments/data/payment-ledger.utils';
import {
  isPaymentAndOrderFullySynchronized,
  validateExistingPaymentConsistency,
} from '../../payments/data/payment-status.utils';
import {
  ConfirmationMonetarySummary,
  OrderConfirmationEvaluation,
} from './order-confirmation.model';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  OrderDto,
} from './order.model';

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

const CONFIRMED_OR_FULFILLING_ORDER_STATUSES = new Set([
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);

/**
 * Strictly parses a positive safe integer route `orderId`.
 */
export function parseStrictConfirmationOrderId(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function buildMonetarySummary(
  order: OrderDto,
  payment: PaymentDto | null,
): ConfirmationMonetarySummary {
  const currency = payment?.currency?.trim().toUpperCase() || 'USD';
  const recordedAmount =
    payment && typeof payment.amount === 'number' && Number.isFinite(payment.amount)
      ? payment.amount
      : null;
  const refundedAmount =
    payment && typeof payment.refundedAmount === 'number' && Number.isFinite(payment.refundedAmount)
      ? payment.refundedAmount
      : 0;
  const refundableBalance =
    payment && typeof payment.refundableBalance === 'number' && Number.isFinite(payment.refundableBalance)
      ? payment.refundableBalance
      : null;

  return {
    itemsSubtotal: order.totalAmount,
    shippingAmount: order.shippingAmount,
    taxAmount: order.taxAmount,
    orderTotal: order.finalAmount,
    recordedPaymentAmount: recordedAmount,
    refundedAmount,
    refundableBalance,
    currency,
  };
}

function hasValidOrderMonetaryShape(order: OrderDto): boolean {
  if (
    typeof order.totalAmount !== 'number' ||
    !Number.isFinite(order.totalAmount) ||
    order.totalAmount < 0 ||
    typeof order.shippingAmount !== 'number' ||
    !Number.isFinite(order.shippingAmount) ||
    order.shippingAmount < 0 ||
    typeof order.taxAmount !== 'number' ||
    !Number.isFinite(order.taxAmount) ||
    order.taxAmount < 0 ||
    typeof order.finalAmount !== 'number' ||
    !Number.isFinite(order.finalAmount) ||
    order.finalAmount <= 0
  ) {
    return false;
  }
  for (const item of order.items) {
    if (
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      typeof item.unitPrice !== 'number' ||
      !Number.isFinite(item.unitPrice) ||
      item.unitPrice < 0 ||
      typeof item.subtotal !== 'number' ||
      !Number.isFinite(item.subtotal) ||
      item.subtotal < 0
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Classifies an authoritative `(OrderDto, PaymentLookupOutcome)` snapshot into an
 * honest customer confirmation and receipt state without fabricating success or hiding
 * pending synchronization, failure, unknown outcomes, refunds, or V2->V3 legacy metadata.
 */
export function evaluateOrderConfirmation(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome,
  expectedCustomerId: number | null,
  refundSync: PaymentDetailRefundSyncState | null = null,
): OrderConfirmationEvaluation {
  const payment = paymentLookup.kind === 'found' ? paymentLookup.payment : null;
  const monetary = buildMonetarySummary(order, payment);
  const simulationNote =
    'Simulated development payment record — no real money was charged and this is not a statutory tax invoice.';

  const orderStatusesValid =
    isKnownOrderStatus(order.orderStatus) &&
    isKnownOrderPaymentStatus(order.paymentStatus) &&
    isKnownOrderInventoryStatus(order.inventoryStatus) &&
    isKnownOrderPaymentClaimStatus(order.paymentClaimStatus) &&
    isKnownOrderReconciliationStatus(order.reconciliationStatus);

  if (
    expectedCustomerId === null ||
    !Number.isSafeInteger(expectedCustomerId) ||
    expectedCustomerId < 1 ||
    order.customerId !== expectedCustomerId
  ) {
    return {
      kind: 'reconciliation-required',
      tone: 'error',
      eyebrow: 'OWNERSHIP VERIFICATION FAILED',
      headline: 'Order ownership could not be verified',
      description: 'The returned order record does not match the signed-in account.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: 'Order customer identity does not match current session.',
      monetary,
    };
  }

  if (!orderStatusesValid || !hasValidOrderMonetaryShape(order)) {
    return {
      kind: 'reconciliation-required',
      tone: 'warning',
      eyebrow: 'RECONCILIATION REQUIRED',
      headline: 'Order confirmation data is incomplete or unrecognized',
      description:
        'Authoritative order lifecycle or monetary values require verification before displaying a confirmation receipt.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: 'Unrecognized order lifecycle or monetary fields.',
      monetary,
    };
  }

  if (paymentLookup.kind === 'forbidden') {
    return {
      kind: 'reconciliation-required',
      tone: 'error',
      eyebrow: 'ACCESS RESTRICTED',
      headline: 'Payment details cannot be accessed for this order',
      description: paymentLookup.message,
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: paymentLookup.message,
      monetary,
    };
  }

  if (paymentLookup.kind === 'unavailable') {
    return {
      kind: 'payment-unavailable',
      tone: 'warning',
      eyebrow: 'PAYMENT VERIFICATION UNAVAILABLE',
      headline: 'Unable to verify payment status right now',
      description:
        'Order details loaded, but Payment Service could not confirm the payment transaction yet. Refresh shortly without placing a duplicate payment.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: paymentLookup.message,
      monetary,
    };
  }

  if (paymentLookup.kind === 'found') {
    const consistency = validateExistingPaymentConsistency(paymentLookup.payment, order, expectedCustomerId);
    const hasRef = Boolean(paymentLookup.payment.paymentReference?.trim());
    if (!consistency.consistent || !hasRef) {
      return {
        kind: 'reconciliation-required',
        tone: 'warning',
        eyebrow: 'RECONCILIATION REQUIRED',
        headline: 'Payment and order totals require verification',
        description:
          consistency.blockingReason ??
          'Recorded payment details could not be matched to the authoritative order total.',
        simulationNote,
        receiptPermitted: false,
        printPermitted: false,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: false,
        shouldPoll: false,
        blockingReason: consistency.blockingReason ?? 'Payment consistency mismatch.',
        monetary,
      };
    }

    const p = paymentLookup.payment;

    // 1. Refund-related states take priority over unqualified completed presentation
    if (
      REFUND_PAYMENT_STATUSES.has(p.status) ||
      order.paymentStatus === 'REFUNDED' ||
      (p.refundedAmount ?? 0) > 0 ||
      (p.refunds?.length ?? 0) > 0
    ) {
      const currency = (p.currency ?? '').trim().toUpperCase();
      const amountCents = toCentsHalfUp(p.amount);
      const refundedAmt =
        typeof p.refundedAmount === 'number' && Number.isFinite(p.refundedAmount)
          ? p.refundedAmount
          : Number.NaN;
      const refundedCents = toNonNegativeCentsHalfUp(refundedAmt);
      const balanceCents =
        p.refundableBalance === undefined || p.refundableBalance === null
          ? amountCents !== null && refundedCents !== null
            ? amountCents - refundedCents
            : null
          : toNonNegativeCentsHalfUp(p.refundableBalance);
      const balanceInvalid =
        amountCents === null ||
        refundedCents === null ||
        balanceCents === null ||
        refundedCents > amountCents ||
        refundedCents + balanceCents !== amountCents;

      const embeddedRefunds = Array.isArray(p.refunds) ? p.refunds : [];
      const refundsList =
        refundSync && refundSync.status === 'verified' ? refundSync.refunds : embeddedRefunds;
      const refundsInvalid =
        !Array.isArray(p.refunds) ||
        !hasUniqueRefunds(refundsList) ||
        refundsList.some((r) => !isValidRefundRecord(r, p.id, order.id, currency));
      const completedSumCents = sumCompletedRefundCents(refundsList);
      const refundSumMismatch =
        refundsList.length > 0 &&
        (completedSumCents === null ||
          refundedCents === null ||
          completedSumCents !== refundedCents);
      const missingRefundRows =
        (refundedCents !== null && refundedCents > 0 && refundsList.length === 0) ||
        ((p.status === 'PARTIALLY_REFUNDED' || p.status === 'REFUNDED') &&
          refundsList.length === 0);
      const statusAmountContradiction =
        (p.status === 'PARTIALLY_REFUNDED' &&
          (refundedCents === null ||
            amountCents === null ||
            refundedCents <= 0 ||
            refundedCents >= amountCents)) ||
        (p.status === 'REFUNDED' &&
          (refundedCents === null || amountCents === null || refundedCents !== amountCents)) ||
        (p.status === 'COMPLETED' &&
          ((refundedCents !== null && refundedCents > 0) ||
            refundsList.some((r) => r.status === 'COMPLETED')));
      const crossServiceContradiction =
        order.paymentStatus === 'REFUNDED' &&
        p.status === 'COMPLETED' &&
        (refundedCents === 0 || refundedCents === null) &&
        refundsList.length === 0;
      const refundNotFinalized =
        p.status === 'REFUND_PENDING' ||
        p.status === 'REFUND_FAILED' ||
        refundsList.some((r) => r.status === 'PENDING' || r.status === 'FAILED');
      const refundSyncBlocked =
        refundSync !== null &&
        refundSync !== undefined &&
        (refundSync.status === 'unavailable' ||
          refundSync.status === 'contradictory' ||
          !refundSync.refundAmountsVerified);
      const allowAdjustedPrint =
        !balanceInvalid &&
        !refundsInvalid &&
        !refundSumMismatch &&
        !missingRefundRows &&
        !statusAmountContradiction &&
        !crossServiceContradiction &&
        !refundNotFinalized &&
        !refundSyncBlocked;

      return {
        kind: 'refund-related',
        tone: 'warning',
        eyebrow: `PAYMENT REFUND ACTIVITY · ${p.status}`,
        headline: `Refund recorded for ${order.orderNumber}`,
        description: allowAdjustedPrint
          ? 'This payment includes refund activity and is shown as an authoritative refund-adjusted transaction record rather than an active unrefunded confirmation.'
          : 'This payment reflects pending, unavailable, or contradictory refund ledger data. Adjusted receipt printing is disabled until refund records reconcile cleanly.',
        simulationNote,
        receiptPermitted: true,
        printPermitted: allowAdjustedPrint,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: false,
        shouldPoll: false,
        blockingReason: allowAdjustedPrint
          ? null
          : (refundSync?.notice ??
            'Adjusted receipt printing disabled while refund records are pending, failed, unavailable, or inconsistent.'),
        monetary,
      };
    }

    // 2. Anomalous or explicit inventory reconciliation required
    if (
      p.status === 'COMPLETED' &&
      (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED' ||
        order.orderStatus === 'CANCELLED' ||
        order.orderStatus === 'FAILED')
    ) {
      return {
        kind: 'reconciliation-required',
        tone: 'warning',
        eyebrow: 'RECONCILIATION REQUIRED',
        headline: `Payment recorded, order ${order.orderNumber} requires reconciliation`,
        description:
          order.orderStatus === 'CANCELLED'
            ? `Payment ${p.paymentReference} completed while the order shows Cancelled status. Support or admin reconciliation is required — do not pay again.`
            : `Payment ${p.paymentReference} is completed, but inventory reconciliation is required before final order confirmation.`,
        simulationNote,
        receiptPermitted: true,
        printPermitted: false,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: false,
        shouldPoll: false,
        blockingReason: 'Reconciliation required before final confirmation.',
        monetary,
      };
    }

    // 3. Fully confirmed V3 synchronized success
    if (isPaymentAndOrderFullySynchronized(order, p, expectedCustomerId)) {
      return {
        kind: 'confirmed',
        tone: 'success',
        eyebrow: 'ORDER CONFIRMED',
        headline: 'Thank you for your order.',
        description: 'Your simulated payment is complete and your order has been confirmed.',
        simulationNote,
        receiptPermitted: true,
        printPermitted: true,
        isFinalConfirmedReceipt: true,
        markConfirmationComplete: true,
        shouldPoll: false,
        blockingReason: null,
        monetary,
      };
    }

    // 4. Legacy V2->V3 historical paid compatibility (paid before V3 claim/deduction fields)
    const isLegacyV2HistoricalPaid =
      p.status === 'COMPLETED' &&
      order.paymentStatus === 'COMPLETED' &&
      order.paymentClaimStatus === 'NONE' &&
      order.reconciliationStatus === 'NONE' &&
      CONFIRMED_OR_FULFILLING_ORDER_STATUSES.has(order.orderStatus) &&
      order.inventoryStatus !== 'FAILED' &&
      order.inventoryStatus !== 'RELEASED';

    if (isLegacyV2HistoricalPaid) {
      return {
        kind: 'historical-completed',
        tone: 'success',
        eyebrow: 'HISTORICAL PAID RECORD',
        headline: `Order ${order.orderNumber} — Payment Recorded`,
        description:
          order.inventoryStatus === 'CONFIRMED'
            ? 'This historical simulated payment is complete and confirmed.'
            : 'This historical simulated payment succeeded prior to current inventory-deduction tracking; displayed read-only without modifying inventory.',
        simulationNote,
        receiptPermitted: true,
        printPermitted: true,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: order.inventoryStatus === 'CONFIRMED',
        shouldPoll: false,
        blockingReason: null,
        monetary,
      };
    }

    // 5. Completed payment still awaiting order/inventory synchronization (HTTP 202 / outbox)
    if (p.status === 'COMPLETED') {
      return {
        kind: 'sync-pending',
        tone: 'warning',
        eyebrow: 'PAYMENT RECORDED · SYNCHRONIZING',
        headline: 'Payment completed — confirming your order',
        description:
          'Your simulated payment succeeded, and final order confirmation and inventory deduction are still completing automatically. Do not pay again.',
        simulationNote,
        receiptPermitted: true,
        printPermitted: true,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: false,
        shouldPoll: true,
        blockingReason: 'Order and inventory synchronization is still in progress.',
        monetary,
      };
    }

    // 6. Abandoned pre-claim attempt
    if (isAbandonedPreClaimPayment(p, order)) {
      return order.orderStatus === 'CANCELLED'
        ? {
            kind: 'cancelled',
            tone: 'neutral',
            eyebrow: 'ORDER CANCELLED',
            headline: `Order ${order.orderNumber} was cancelled`,
            description:
              p.failureReason ?? 'This order was cancelled before payment completed; no charge occurred.',
            simulationNote,
            receiptPermitted: false,
            printPermitted: false,
            isFinalConfirmedReceipt: false,
            markConfirmationComplete: false,
            shouldPoll: false,
            blockingReason: 'Order was cancelled before payment settled.',
            monetary,
          }
        : {
            kind: 'failed',
            tone: 'error',
            eyebrow: 'CHECKOUT ATTEMPT DID NOT COMPLETE',
            headline: `Order ${order.orderNumber} cannot issue a confirmation`,
            description:
              p.failureReason ?? 'The earlier payment attempt closed without charging your account.',
            simulationNote,
            receiptPermitted: false,
            printPermitted: false,
            isFinalConfirmedReceipt: false,
            markConfirmationComplete: false,
            shouldPoll: false,
            blockingReason: 'Payment attempt was abandoned before charge.',
            monetary,
          };
    }

    // 7. Unknown or active in-progress payment
    if (
      p.status === 'UNKNOWN' ||
      order.paymentClaimStatus === 'UNKNOWN' ||
      IN_PROGRESS_PAYMENT_STATUSES.has(p.status) ||
      order.paymentClaimStatus === 'ACTIVE'
    ) {
      return {
        kind: 'unknown-or-processing',
        tone: 'warning',
        eyebrow: p.status === 'UNKNOWN' ? 'OUTCOME UNCONFIRMED' : 'PAYMENT IN PROGRESS',
        headline:
          p.status === 'UNKNOWN' || order.paymentClaimStatus === 'UNKNOWN'
            ? 'Previous payment outcome is unconfirmed'
            : 'Payment attempt is currently in progress',
        description:
          p.status === 'UNKNOWN' || order.paymentClaimStatus === 'UNKNOWN'
            ? 'We cannot confirm whether the previous simulated charge settled. Check payment status before placing another order.'
            : 'An active payment attempt is underway. Check payment status once settlement completes.',
        simulationNote,
        receiptPermitted: false,
        printPermitted: false,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: false,
        shouldPoll: false,
        blockingReason: 'Payment has not reached a confirmed settled state.',
        monetary,
      };
    }

    // 8. Definitive failure
    if (p.status === 'FAILED' || !isKnownPaymentRecordStatus(p.status)) {
      const releaseDone =
        order.orderStatus === 'FAILED' &&
        (order.inventoryStatus === 'RELEASED' || order.inventoryStatus === 'FAILED');
      return {
        kind: 'failed',
        tone: 'error',
        eyebrow: 'PAYMENT FAILED',
        headline: 'Payment did not succeed',
        description: releaseDone
          ? 'No confirmation receipt was issued and reserved inventory has been released. Start a new checkout order if you still want to purchase.'
          : 'No confirmation receipt was issued. Stock release synchronization is still completing asynchronously and inventory has not yet been confirmed as released.',
        simulationNote,
        receiptPermitted: false,
        printPermitted: false,
        isFinalConfirmedReceipt: false,
        markConfirmationComplete: false,
        shouldPoll: false,
        blockingReason: 'Order payment failed permanently.',
        monetary,
      };
    }
  }

  // paymentLookup.kind === 'not-found'
  if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED' || order.paymentStatus === 'COMPLETED') {
    return {
      kind: 'reconciliation-required',
      tone: 'warning',
      eyebrow: 'RECONCILIATION REQUIRED',
      headline: `Order ${order.orderNumber} requires status reconciliation`,
      description:
        'Order records show completed or reconciliation-flagged status without a matching payment record. Refresh status rather than paying again.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: 'Payment record not found while order flags require reconciliation.',
      monetary,
    };
  }

  if (order.paymentClaimStatus === 'UNKNOWN' || order.paymentClaimStatus === 'ACTIVE') {
    return {
      kind: 'unknown-or-processing',
      tone: 'warning',
      eyebrow: order.paymentClaimStatus === 'UNKNOWN' ? 'OUTCOME UNCONFIRMED' : 'CLAIM ACTIVE',
      headline:
        order.paymentClaimStatus === 'UNKNOWN'
          ? 'Previous payment outcome is unconfirmed'
          : 'A payment attempt is active on this order',
      description: 'Return to payment status to check reconciliation before taking further action.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: 'Active or unconfirmed payment claim lock.',
      monetary,
    };
  }

  if (order.orderStatus === 'CANCELLED') {
    return {
      kind: 'cancelled',
      tone: 'neutral',
      eyebrow: 'ORDER CANCELLED',
      headline: `Order ${order.orderNumber} has been cancelled`,
      description:
        'This order was cancelled and no simulated payment confirmation receipt is available.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: 'Order is cancelled.',
      monetary,
    };
  }

  if (order.orderStatus === 'FAILED' || order.paymentStatus === 'FAILED' || order.paymentClaimStatus === 'FAILED') {
    const released = order.inventoryStatus === 'RELEASED' || order.inventoryStatus === 'FAILED';
    return {
      kind: 'failed',
      tone: 'error',
      eyebrow: 'ORDER PAYMENT FAILED',
      headline: `Order ${order.orderNumber} did not complete`,
      description: released
        ? 'No payment confirmation exists and reserved stock has been released.'
        : 'No payment confirmation exists and inventory release is finishing asynchronously.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: order.failureReason ?? 'Order failed.',
      monetary,
    };
  }

  if (order.paymentStatus === 'REFUNDED') {
    return {
      kind: 'refund-related',
      tone: 'warning',
      eyebrow: 'REFUND RECORDED',
      headline: `Order ${order.orderNumber} reflects refund status`,
      description: 'Order status reflects a refunded state; open Payment Status for details.',
      simulationNote,
      receiptPermitted: false,
      printPermitted: false,
      isFinalConfirmedReceipt: false,
      markConfirmationComplete: false,
      shouldPoll: false,
      blockingReason: null,
      monetary,
    };
  }

  return {
    kind: 'unpaid',
    tone: 'neutral',
    eyebrow: 'PAYMENT NOT YET COMPLETED',
    headline: 'Confirmation is not available yet',
    description: `Order ${order.orderNumber} is awaiting simulated payment settlement. Complete payment or review your order details first.`,
    simulationNote,
    receiptPermitted: false,
    printPermitted: false,
    isFinalConfirmedReceipt: false,
    markConfirmationComplete: false,
    shouldPoll: false,
    blockingReason: 'Payment has not completed for this order.',
    monetary,
  };
}

export function formatMonetaryEqualsZero(value: number): boolean {
  const cents = toCentsHalfUp(value);
  return cents !== null && cents === 0;
}
