import { formatCurrencyAmount } from '../../../core/utils/monetary.utils';
import {
  isKnownPaymentRecordStatus,
  PaymentDto,
  PaymentLookupOutcome,
  PaymentRecordStatus,
} from '../../payments/data/payment.model';
import {
  describePaymentMethodLabel,
  isPaymentAndOrderFullySynchronized,
  validateExistingPaymentConsistency,
} from '../../payments/data/payment-status.utils';
import {
  OrderCancellationEligibility,
  OrderDetailPaymentPresentation,
} from './order-detail.model';
import { evaluateOrderConfirmation } from './order-confirmation.utils';
import { evaluatePaymentEligibility, isSelfCancelEligible } from './order-status.utils';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  OrderDto,
  SELF_CANCEL_ELIGIBLE_INVENTORY_STATUSES,
  SELF_CANCEL_ELIGIBLE_ORDER_STATUSES,
  SELF_CANCEL_ELIGIBLE_PAYMENT_CLAIM_STATUSES,
  SELF_CANCEL_ELIGIBLE_PAYMENT_STATUSES,
  SELF_CANCEL_ELIGIBLE_RECONCILIATION_STATUSES,
} from './order.model';

const CANCELLABLE_PAYMENT_RECORD_STATUSES = new Set<PaymentRecordStatus>(['FAILED']);

/**
 * Strictly parses positive safe integer route `id` parameters before dispatching any API call.
 */
export function parseStrictOrderDetailId(raw: string | number | null | undefined): number | null {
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

/**
 * Evaluates authoritative customer self-cancellation eligibility.
 * Fails closed whenever ownership, status enums, live payment lookup, local payment recovery markers,
 * or unresolved cancellation markers indicate ambiguity or settlement risk.
 */
export function evaluateCancellationEligibility(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome | null,
  expectedCustomerId: number | null,
  localFlags?: {
    readonly hasUnresolvedPaymentAttempt?: boolean;
    readonly hasUnresolvedCancellation?: boolean;
  },
): OrderCancellationEligibility {
  if (
    expectedCustomerId === null ||
    !Number.isSafeInteger(expectedCustomerId) ||
    expectedCustomerId < 1 ||
    order.customerId !== expectedCustomerId
  ) {
    return {
      eligible: false,
      blockingReason: 'Only the signed-in order owner can cancel this order.',
      requiresLookupRefresh: false,
    };
  }

  if (localFlags?.hasUnresolvedCancellation) {
    return {
      eligible: false,
      blockingReason:
        'A previous cancellation request outcome is still unconfirmed. Refresh order status before taking another action.',
      requiresLookupRefresh: false,
    };
  }

  if (localFlags?.hasUnresolvedPaymentAttempt) {
    return {
      eligible: false,
      blockingReason:
        'A recent payment attempt in this session has an unconfirmed outcome. Check payment status before cancelling.',
      requiresLookupRefresh: false,
    };
  }

  if (order.orderStatus === 'CANCELLED') {
    return {
      eligible: false,
      blockingReason: 'This order has already been cancelled.',
      requiresLookupRefresh: false,
    };
  }

  if (order.paymentStatus === 'COMPLETED' || order.paymentClaimStatus === 'COMPLETED') {
    return {
      eligible: false,
      blockingReason:
        'Paid orders cannot be cancelled directly without a verified administrative refund workflow.',
      requiresLookupRefresh: false,
    };
  }

  if (order.paymentStatus === 'REFUNDED') {
    return {
      eligible: false,
      blockingReason: 'Refunded orders cannot be cancelled.',
      requiresLookupRefresh: false,
    };
  }

  if (
    !isKnownOrderStatus(order.orderStatus) ||
    !SELF_CANCEL_ELIGIBLE_ORDER_STATUSES.has(order.orderStatus)
  ) {
    return {
      eligible: false,
      blockingReason:
        order.orderStatus === 'FAILED'
          ? 'Failed orders are already terminated and cannot be cancelled.'
          : 'Only unpaid pending orders in supported states are eligible for self-cancellation.',
      requiresLookupRefresh: false,
    };
  }

  if (
    !isKnownOrderPaymentClaimStatus(order.paymentClaimStatus) ||
    !SELF_CANCEL_ELIGIBLE_PAYMENT_CLAIM_STATUSES.has(order.paymentClaimStatus)
  ) {
    return {
      eligible: false,
      blockingReason:
        order.paymentClaimStatus === 'ACTIVE'
          ? 'A payment attempt is currently active for this order. Wait for or reconcile payment status before cancelling.'
          : order.paymentClaimStatus === 'UNKNOWN'
            ? 'A previous payment outcome is unconfirmed. Reconcile payment status before cancelling.'
            : order.paymentClaimStatus === 'COMPLETED'
              ? 'Paid orders cannot be cancelled directly without a verified administrative refund workflow.'
              : 'Order payment claim state does not permit self-cancellation.',
      requiresLookupRefresh: false,
    };
  }

  if (
    !isKnownOrderReconciliationStatus(order.reconciliationStatus) ||
    !SELF_CANCEL_ELIGIBLE_RECONCILIATION_STATUSES.has(order.reconciliationStatus)
  ) {
    return {
      eligible: false,
      blockingReason:
        'Inventory reconciliation status blocks self-cancellation until order synchronization completes.',
      requiresLookupRefresh: false,
    };
  }

  if (
    !isKnownOrderInventoryStatus(order.inventoryStatus) ||
    !SELF_CANCEL_ELIGIBLE_INVENTORY_STATUSES.has(order.inventoryStatus)
  ) {
    return {
      eligible: false,
      blockingReason:
        order.inventoryStatus === 'CONFIRMED' || order.inventoryStatus === 'PARTIALLY_CONFIRMED'
          ? 'Orders with permanently deducted inventory cannot be self-cancelled.'
          : 'Order inventory state is unsupported for customer self-cancellation.',
      requiresLookupRefresh: false,
    };
  }

  if (
    !SELF_CANCEL_ELIGIBLE_PAYMENT_STATUSES.has(order.paymentStatus) ||
    !isSelfCancelEligible(order, expectedCustomerId)
  ) {
    return {
      eligible: false,
      blockingReason:
        order.paymentStatus === 'COMPLETED'
          ? 'Paid orders cannot be cancelled directly without a verified administrative refund workflow.'
          : order.paymentStatus === 'REFUNDED'
            ? 'Refunded orders cannot be cancelled.'
            : 'Only unpaid pending orders in supported states are eligible for self-cancellation.',
      requiresLookupRefresh: false,
    };
  }

  if (paymentLookup === null || paymentLookup.kind === 'unavailable') {
    return {
      eligible: false,
      blockingReason:
        'Cancellation is disabled until Payment Service confirms no active or completed charge exists.',
      requiresLookupRefresh: true,
    };
  }

  if (paymentLookup.kind === 'forbidden') {
    return {
      eligible: false,
      blockingReason: 'Payment access verification failed for this order.',
      requiresLookupRefresh: false,
    };
  }

  if (paymentLookup.kind === 'found') {
    const payment = paymentLookup.payment;
    const consistency = validateExistingPaymentConsistency(payment, order, expectedCustomerId);
    if (!consistency.consistent) {
      return {
        eligible: false,
        blockingReason:
          consistency.blockingReason ??
          'Associated payment record failed ownership or consistency checks.',
        requiresLookupRefresh: false,
      };
    }
    if (!isKnownPaymentRecordStatus(payment.status) || !CANCELLABLE_PAYMENT_RECORD_STATUSES.has(payment.status)) {
      return {
        eligible: false,
        blockingReason:
          payment.status === 'COMPLETED'
            ? 'Payment is already recorded on Payment Service; paid orders cannot be self-cancelled.'
            : payment.status === 'UNKNOWN'
              ? 'Payment Service holds an unconfirmed outcome for this order; reconcile before cancelling.'
              : 'An active, settled, refunded, or unrecognized payment record blocks self-cancellation.',
        requiresLookupRefresh: false,
      };
    }
    if ((payment.refundedAmount ?? 0) > 0 || (payment.refunds?.length ?? 0) > 0) {
      return {
        eligible: false,
        blockingReason: 'Orders with recorded refund activity cannot be self-cancelled.',
        requiresLookupRefresh: false,
      };
    }
  }

  return {
    eligible: true,
    blockingReason: null,
    requiresLookupRefresh: false,
  };
}

function buildTransactionTimestampInfo(payment: PaymentDto | null): {
  timestamp: string | null;
  label: string;
} {
  if (!payment) {
    return { timestamp: null, label: 'Payment timestamp' };
  }
  if (payment.transactionDate) {
    return { timestamp: payment.transactionDate, label: 'Payment transaction time' };
  }
  if (payment.createdAt) {
    return { timestamp: payment.createdAt, label: 'Payment attempt recorded' };
  }
  return { timestamp: null, label: 'Payment timestamp' };
}

/**
 * Computes honest, provenance-aware payment & monetary summary presentation for `OrderDetailPage`.
 * Distinguishes attempted vs settled amounts, keeps `transactionDate` separate from `order.createdAt`,
 * gates payment continuation behind strict eligibility + unresolved-cancellation protection, and gates
 * receipt links strictly using `evaluateOrderConfirmation`.
 */
export function evaluateOrderDetailPayment(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome | null,
  expectedCustomerId: number | null,
  options?: {
    readonly hasUnresolvedCancellation?: boolean;
    readonly hasUnresolvedPaymentAttempt?: boolean;
  },
): OrderDetailPaymentPresentation {
  const confirmationEval =
    paymentLookup !== null
      ? evaluateOrderConfirmation(order, paymentLookup, expectedCustomerId)
      : null;

  const payment = paymentLookup?.kind === 'found' ? paymentLookup.payment : null;
  const currency =
    payment?.currency?.trim().toUpperCase() || order.currency?.trim().toUpperCase() || 'INR';
  const methodLabel = payment ? describePaymentMethodLabel(payment.paymentMethod) : null;
  const refundedAmount =
    payment && typeof payment.refundedAmount === 'number' && Number.isFinite(payment.refundedAmount)
      ? payment.refundedAmount
      : 0;
  const refundableBalance =
    payment && typeof payment.refundableBalance === 'number' && Number.isFinite(payment.refundableBalance)
      ? payment.refundableBalance
      : null;
  const hasRefundActivity = Boolean(
    payment && (refundedAmount > 0 || (payment.refunds?.length ?? 0) > 0),
  );
  const tsInfo = buildTransactionTimestampInfo(payment);

  const rawEligibility = evaluatePaymentEligibility(order, expectedCustomerId, {
    baselineMissing: false,
  });

  const canContinuePayment =
    rawEligibility.eligible &&
    paymentLookup !== null &&
    paymentLookup.kind !== 'unavailable' &&
    paymentLookup.kind !== 'forbidden' &&
    paymentLookup.kind !== 'found' &&
    !options?.hasUnresolvedCancellation &&
    !options?.hasUnresolvedPaymentAttempt;

  const canCheckPaymentStatus =
    order.orderStatus !== 'CANCELLED' &&
    (order.paymentClaimStatus === 'ACTIVE' ||
      order.paymentClaimStatus === 'UNKNOWN' ||
      payment?.status === 'UNKNOWN' ||
      payment?.status === 'INITIATED' ||
      payment?.status === 'PENDING' ||
      payment?.status === 'PROCESSING' ||
      options?.hasUnresolvedPaymentAttempt === true);

  const canViewReceipt = Boolean(confirmationEval?.receiptPermitted && payment !== null);

  let actionNotice: string | null = null;
  if (options?.hasUnresolvedCancellation) {
    actionNotice =
      'Payment continuation is paused while a recent cancellation outcome is unconfirmed.';
  } else if (paymentLookup?.kind === 'unavailable') {
    actionNotice =
      'Payment continuation and cancellation are paused while Payment Service is unavailable.';
  }

  if (paymentLookup === null || paymentLookup.kind === 'unavailable') {
    return {
      kind: 'unavailable',
      headline: 'Payment lookup temporarily unavailable',
      detail:
        'Order details loaded from Order Service, but Payment Service could not be reached. Refresh status before assuming no payment exists.',
      badgeLabel: 'Payment status unavailable',
      badgeVariant: 'warning',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: null,
      methodLabel: null,
      attemptedAmountLabel: null,
      attemptedAmount: null,
      settledAmount: null,
      settledAmountText: 'Unavailable',
      refundedAmount: 0,
      refundableBalance: null,
      hasRefundActivity: false,
      transactionTimestamp: null,
      transactionTimestampLabel: 'Payment timestamp',
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: false,
      paymentStatusRoute: null,
      canViewReceipt: false,
      receiptRoute: null,
      actionNotice,
    };
  }

  if (paymentLookup.kind === 'not-found') {
    if (order.orderStatus === 'CANCELLED') {
      return {
        kind: 'cancelled-unpaid',
        headline: 'Cancelled — no payment recorded',
        detail: 'No settled payment record exists for this cancelled order.',
        badgeLabel: 'Unpaid — cancelled',
        badgeVariant: 'neutral',
        currency,
        itemsSubtotal: order.totalAmount,
        shippingAmount: order.shippingAmount,
        taxAmount: order.taxAmount,
        orderTotal: order.finalAmount,
        recordedPayment: null,
        methodLabel: null,
        attemptedAmountLabel: null,
        attemptedAmount: null,
        settledAmount: 0,
        settledAmountText: formatCurrencyAmount(0, currency),
        refundedAmount: 0,
        refundableBalance: null,
        hasRefundActivity: false,
        transactionTimestamp: null,
        transactionTimestampLabel: 'Payment timestamp',
        canContinuePayment: false,
        paymentContinuationRoute: null,
        canCheckPaymentStatus: false,
        paymentStatusRoute: null,
        canViewReceipt: false,
        receiptRoute: null,
        actionNotice,
      };
    }

    if (order.paymentClaimStatus === 'UNKNOWN') {
      return {
        kind: 'unknown',
        headline: 'Payment outcome unconfirmed',
        detail:
          'Order Service holds an unconfirmed payment claim even though no finalized payment record was returned. Check payment status before retrying.',
        badgeLabel: 'Outcome unconfirmed',
        badgeVariant: 'warning',
        currency,
        itemsSubtotal: order.totalAmount,
        shippingAmount: order.shippingAmount,
        taxAmount: order.taxAmount,
        orderTotal: order.finalAmount,
        recordedPayment: null,
        methodLabel: null,
        attemptedAmountLabel: null,
        attemptedAmount: null,
        settledAmount: null,
        settledAmountText: 'Outcome unconfirmed',
        refundedAmount: 0,
        refundableBalance: null,
        hasRefundActivity: false,
        transactionTimestamp: null,
        transactionTimestampLabel: 'Payment timestamp',
        canContinuePayment: false,
        paymentContinuationRoute: null,
        canCheckPaymentStatus: true,
        paymentStatusRoute: ['/checkout/payment', order.id],
        canViewReceipt: false,
        receiptRoute: null,
        actionNotice,
      };
    }

    if (order.paymentClaimStatus === 'ACTIVE') {
      return {
        kind: 'in-progress',
        headline: 'Payment attempt in progress',
        detail:
          'An active payment claim holds this order. Check payment status to complete or reconcile the attempt.',
        badgeLabel: 'Attempt in progress',
        badgeVariant: 'warning',
        currency,
        itemsSubtotal: order.totalAmount,
        shippingAmount: order.shippingAmount,
        taxAmount: order.taxAmount,
        orderTotal: order.finalAmount,
        recordedPayment: null,
        methodLabel: null,
        attemptedAmountLabel: null,
        attemptedAmount: null,
        settledAmount: null,
        settledAmountText: 'Outcome unconfirmed',
        refundedAmount: 0,
        refundableBalance: null,
        hasRefundActivity: false,
        transactionTimestamp: null,
        transactionTimestampLabel: 'Payment timestamp',
        canContinuePayment: false,
        paymentContinuationRoute: null,
        canCheckPaymentStatus: true,
        paymentStatusRoute: ['/checkout/payment', order.id],
        canViewReceipt: false,
        receiptRoute: null,
        actionNotice,
      };
    }

    if (order.orderStatus === 'FAILED') {
      return {
        kind: 'failed',
        headline: 'No payment charged',
        detail:
          'Order failed before payment completion; no charge was recorded on Payment Service.',
        badgeLabel: 'No charge recorded',
        badgeVariant: 'neutral',
        currency,
        itemsSubtotal: order.totalAmount,
        shippingAmount: order.shippingAmount,
        taxAmount: order.taxAmount,
        orderTotal: order.finalAmount,
        recordedPayment: null,
        methodLabel: null,
        attemptedAmountLabel: null,
        attemptedAmount: null,
        settledAmount: 0,
        settledAmountText: formatCurrencyAmount(0, currency),
        refundedAmount: 0,
        refundableBalance: null,
        hasRefundActivity: false,
        transactionTimestamp: null,
        transactionTimestampLabel: 'Payment timestamp',
        canContinuePayment: false,
        paymentContinuationRoute: null,
        canCheckPaymentStatus: false,
        paymentStatusRoute: null,
        canViewReceipt: false,
        receiptRoute: null,
        actionNotice,
      };
    }

    return {
      kind: 'unpaid',
      headline: canContinuePayment
        ? 'Awaiting simulated payment'
        : 'Payment unavailable while order checks complete',
      detail: canContinuePayment
        ? 'Stock is reserved. Continue through Order Review to verify your order summary before opening payment.'
        : rawEligibility.blockingReason ?? 'No payment has been recorded for this order.',
      badgeLabel: 'Awaiting payment',
      badgeVariant: 'warning',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: null,
      methodLabel: null,
      attemptedAmountLabel: null,
      attemptedAmount: null,
      settledAmount: 0,
      settledAmountText: formatCurrencyAmount(0, currency),
      refundedAmount: 0,
      refundableBalance: null,
      hasRefundActivity: false,
      transactionTimestamp: null,
      transactionTimestampLabel: 'Payment timestamp',
      canContinuePayment,
      paymentContinuationRoute: canContinuePayment ? ['/checkout/order', order.id] : null,
      canCheckPaymentStatus,
      paymentStatusRoute: canCheckPaymentStatus ? ['/checkout/payment', order.id] : null,
      canViewReceipt: false,
      receiptRoute: null,
      actionNotice,
    };
  }

  if (paymentLookup.kind !== 'found') {
    return {
      kind: 'reconciliation-required',
      headline: 'Payment access restricted',
      detail: paymentLookup.message || 'You are not authorized to access payment details for this order.',
      badgeLabel: 'Access restricted',
      badgeVariant: 'error',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: null,
      methodLabel: null,
      attemptedAmountLabel: null,
      attemptedAmount: null,
      settledAmount: null,
      settledAmountText: 'Unavailable',
      refundedAmount: 0,
      refundableBalance: null,
      hasRefundActivity: false,
      transactionTimestamp: null,
      transactionTimestampLabel: 'Payment timestamp',
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: false,
      paymentStatusRoute: null,
      canViewReceipt: false,
      receiptRoute: null,
      actionNotice,
    };
  }

  // paymentLookup.kind === 'found'
  const foundPayment = paymentLookup.payment;
  const consistency = validateExistingPaymentConsistency(foundPayment, order, expectedCustomerId);

  if (!consistency.consistent || confirmationEval?.kind === 'reconciliation-required') {
    const isCompleted = foundPayment.status === 'COMPLETED';
    return {
      kind: 'reconciliation-required',
      headline: confirmationEval?.headline ?? 'Order & payment reconciliation required',
      detail:
        consistency.blockingReason ??
        confirmationEval?.description ??
        'Order and payment records require review before further actions.',
      badgeLabel: isCompleted ? 'Paid — review needed' : 'Reconciliation required',
      badgeVariant: 'warning',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: foundPayment,
      methodLabel,
      attemptedAmountLabel: isCompleted ? 'Recorded Payment Amount' : 'Attempted Payment Amount',
      attemptedAmount: foundPayment.amount,
      settledAmount: isCompleted ? foundPayment.amount : null,
      settledAmountText: isCompleted ? 'Settled' : 'Outcome unconfirmed',
      refundedAmount,
      refundableBalance,
      hasRefundActivity,
      transactionTimestamp: tsInfo.timestamp,
      transactionTimestampLabel: tsInfo.label,
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: false,
      paymentStatusRoute: null,
      canViewReceipt,
      receiptRoute: canViewReceipt ? ['/orders', order.id, 'confirmation'] : null,
      actionNotice,
    };
  }

  if (confirmationEval?.kind === 'refund-related') {
    return {
      kind: 'refund-related',
      headline: confirmationEval.headline,
      detail: confirmationEval.description,
      badgeLabel: foundPayment.status === 'REFUNDED' ? 'Refunded' : 'Refund recorded',
      badgeVariant: 'neutral',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: foundPayment,
      methodLabel,
      attemptedAmountLabel: 'Original Recorded Payment',
      attemptedAmount: foundPayment.amount,
      settledAmount: foundPayment.amount,
      settledAmountText: 'Settled (refund activity recorded)',
      refundedAmount,
      refundableBalance,
      hasRefundActivity: true,
      transactionTimestamp: tsInfo.timestamp,
      transactionTimestampLabel: tsInfo.label,
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: false,
      paymentStatusRoute: null,
      canViewReceipt,
      receiptRoute: canViewReceipt ? ['/orders', order.id, 'confirmation'] : null,
      actionNotice,
    };
  }

  if (foundPayment.status === 'FAILED') {
    return {
      kind: 'failed',
      headline: 'Payment failed — no funds settled',
      detail:
        foundPayment.failureReason ??
        order.failureReason ??
        'The simulated payment attempt failed. Start a new checkout order if you still want to purchase.',
      badgeLabel: 'Payment failed',
      badgeVariant: 'error',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: foundPayment,
      methodLabel,
      attemptedAmountLabel: 'Attempted Payment Amount',
      attemptedAmount: foundPayment.amount,
      settledAmount: 0,
      settledAmountText: `${formatCurrencyAmount(0, currency)} (No charge settled)`,
      refundedAmount: 0,
      refundableBalance: null,
      hasRefundActivity: false,
      transactionTimestamp: tsInfo.timestamp,
      transactionTimestampLabel: tsInfo.label,
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: false,
      paymentStatusRoute: null,
      canViewReceipt: false,
      receiptRoute: null,
      actionNotice,
    };
  }

  if (
    foundPayment.status === 'UNKNOWN' ||
    order.paymentClaimStatus === 'UNKNOWN' ||
    foundPayment.status === 'INITIATED' ||
    foundPayment.status === 'PENDING' ||
    foundPayment.status === 'PROCESSING'
  ) {
    const isUnknown = foundPayment.status === 'UNKNOWN' || order.paymentClaimStatus === 'UNKNOWN';
    return {
      kind: isUnknown ? 'unknown' : 'in-progress',
      headline: isUnknown ? 'Payment outcome unconfirmed' : 'Payment processing in progress',
      detail: isUnknown
        ? 'Settlement could not be verified automatically. Check payment status or refresh before taking action.'
        : 'A payment attempt is currently in progress for this order.',
      badgeLabel: isUnknown ? 'Outcome unconfirmed' : 'Attempt in progress',
      badgeVariant: 'warning',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: foundPayment,
      methodLabel,
      attemptedAmountLabel: 'Attempted Payment Amount',
      attemptedAmount: foundPayment.amount,
      settledAmount: null,
      settledAmountText: 'Outcome unconfirmed',
      refundedAmount: 0,
      refundableBalance: null,
      hasRefundActivity: false,
      transactionTimestamp: tsInfo.timestamp,
      transactionTimestampLabel: tsInfo.label,
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: true,
      paymentStatusRoute: ['/checkout/payment', order.id],
      canViewReceipt: false,
      receiptRoute: null,
      actionNotice,
    };
  }

  if (foundPayment.status === 'COMPLETED') {
    const synced = isPaymentAndOrderFullySynchronized(order, foundPayment, expectedCustomerId);
    const historical = confirmationEval?.kind === 'historical-completed';
    if (synced || historical) {
      return {
        kind: 'settled',
        headline: historical ? 'Payment recorded (historical order)' : 'Simulated payment settled',
        detail: historical
          ? 'Payment Service confirms this completed simulated transaction for your historical order.'
          : 'Payment Service and Order Service confirm this simulated payment.',
        badgeLabel: 'Paid',
        badgeVariant: 'success',
        currency,
        itemsSubtotal: order.totalAmount,
        shippingAmount: order.shippingAmount,
        taxAmount: order.taxAmount,
        orderTotal: order.finalAmount,
        recordedPayment: foundPayment,
        methodLabel,
        attemptedAmountLabel: null,
        attemptedAmount: null,
        settledAmount: foundPayment.amount,
        settledAmountText: 'Settled',
        refundedAmount,
        refundableBalance,
        hasRefundActivity,
        transactionTimestamp: tsInfo.timestamp,
        transactionTimestampLabel: tsInfo.label,
        canContinuePayment: false,
        paymentContinuationRoute: null,
        canCheckPaymentStatus: false,
        paymentStatusRoute: null,
        canViewReceipt,
        receiptRoute: canViewReceipt ? ['/orders', order.id, 'confirmation'] : null,
        actionNotice,
      };
    }

    return {
      kind: 'sync-pending',
      headline: 'Payment recorded — order synchronization pending',
      detail:
        'Payment Service recorded a completed transaction while Order Service confirmation is still synchronizing.',
      badgeLabel: 'Payment recorded — sync pending',
      badgeVariant: 'warning',
      currency,
      itemsSubtotal: order.totalAmount,
      shippingAmount: order.shippingAmount,
      taxAmount: order.taxAmount,
      orderTotal: order.finalAmount,
      recordedPayment: foundPayment,
      methodLabel,
      attemptedAmountLabel: null,
      attemptedAmount: null,
      settledAmount: foundPayment.amount,
      settledAmountText: 'Settled',
      refundedAmount,
      refundableBalance,
      hasRefundActivity,
      transactionTimestamp: tsInfo.timestamp,
      transactionTimestampLabel: tsInfo.label,
      canContinuePayment: false,
      paymentContinuationRoute: null,
      canCheckPaymentStatus: false,
      paymentStatusRoute: null,
      canViewReceipt,
      receiptRoute: canViewReceipt ? ['/orders', order.id, 'confirmation'] : null,
      actionNotice,
    };
  }

  return {
    kind: 'reconciliation-required',
    headline: 'Payment status unrecognized',
    detail: 'Payment Service returned an unsupported payment status.',
    badgeLabel: 'Status unrecognized',
    badgeVariant: 'neutral',
    currency,
    itemsSubtotal: order.totalAmount,
    shippingAmount: order.shippingAmount,
    taxAmount: order.taxAmount,
    orderTotal: order.finalAmount,
    recordedPayment: foundPayment,
    methodLabel,
    attemptedAmountLabel: 'Recorded Amount',
    attemptedAmount: foundPayment.amount,
    settledAmount: null,
    settledAmountText: 'Unverified',
    refundedAmount,
    refundableBalance,
    hasRefundActivity,
    transactionTimestamp: tsInfo.timestamp,
    transactionTimestampLabel: tsInfo.label,
    canContinuePayment: false,
    paymentContinuationRoute: null,
    canCheckPaymentStatus: false,
    paymentStatusRoute: null,
    canViewReceipt: false,
    receiptRoute: null,
    actionNotice,
  };
}
