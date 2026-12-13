import { PaymentLookupOutcome } from '../../payments/data/payment.model';
import {
  OrderLifecycleEvaluation,
  OrderLifecycleStep,
  OrderLifecycleStepStatus,
} from './order-detail.model';
import { isKnownOrderStatus, OrderDto } from './order.model';

const LINEAR_LIFECYCLE_STAGES = [
  { id: 'PENDING', label: 'Order placed' },
  { id: 'CONFIRMED', label: 'Order confirmed' },
  { id: 'PROCESSING', label: 'Processing' },
  { id: 'SHIPPED', label: 'Shipped' },
  { id: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { id: 'DELIVERED', label: 'Delivered' },
] as const;

const TRACKING_DISCLOSURE =
  'Order lifecycle tracking reflects Order Service state transitions. Carrier tracking numbers, courier scans, and delivery date estimates are not provided.';

function resolvePendingPlacementNote(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome | null,
): string {
  const payment = paymentLookup?.kind === 'found' ? paymentLookup.payment : null;
  if (order.paymentClaimStatus === 'COMPLETED' || payment?.status === 'COMPLETED') {
    return 'Payment recorded — awaiting order confirmation sync';
  }
  if (order.paymentClaimStatus === 'UNKNOWN' || payment?.status === 'UNKNOWN') {
    return 'Payment outcome unconfirmed — awaiting reconciliation';
  }
  if (
    order.paymentClaimStatus === 'ACTIVE' ||
    payment?.status === 'INITIATED' ||
    payment?.status === 'PENDING' ||
    payment?.status === 'PROCESSING'
  ) {
    return 'Payment attempt in progress';
  }
  if (order.inventoryStatus === 'FAILED') {
    return 'Inventory reservation could not be completed';
  }
  if (order.inventoryStatus === 'RESERVED') {
    return 'Stock reserved — awaiting payment and confirmation';
  }
  return 'Awaiting inventory reservation and payment';
}

function buildLinearStageNote(
  stageId: (typeof LINEAR_LIFECYCLE_STAGES)[number]['id'],
  status: OrderLifecycleStepStatus,
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome | null,
): string | null {
  if (stageId === 'PENDING') {
    if (status === 'current') {
      return resolvePendingPlacementNote(order, paymentLookup);
    }
    return order.createdAt ? 'Placed in Order Service' : 'Placement timestamp unavailable';
  }

  if (status === 'completed') {
    if (stageId === 'DELIVERED' && order.orderStatus === 'DELIVERED') {
      return 'Current authoritative order status';
    }
    return 'Earlier lifecycle stage implied by monotonic order status';
  }

  if (status === 'current') {
    if (stageId === 'CONFIRMED') {
      if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
        return 'Order confirmed, but inventory reconciliation is required';
      }
      if (order.paymentStatus !== 'COMPLETED') {
        return 'Order status is Confirmed while payment state requires review';
      }
      if (order.inventoryStatus === 'CONFIRMED') {
        return 'Order and inventory confirmed';
      }
      return 'Order confirmed; inventory confirmation pending';
    }
    if (stageId === 'DELIVERED') {
      return 'Current authoritative order status';
    }
    return 'Current authoritative stage (transition timestamp not recorded by backend)';
  }

  return null;
}

function buildPaymentDistinctionNote(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome | null,
): string | null {
  const payment = paymentLookup?.kind === 'found' ? paymentLookup.payment : null;

  if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
    return 'Inventory reconciliation is required; order lifecycle and payment records are tracked independently.';
  }
  if (
    order.orderStatus === 'PENDING' &&
    (order.paymentClaimStatus === 'COMPLETED' || payment?.status === 'COMPLETED')
  ) {
    return 'Payment is recorded on Payment Service while Order Service lifecycle confirmation is still pending synchronization.';
  }
  if (
    order.orderStatus === 'FAILED' &&
    order.paymentStatus === 'PENDING' &&
    order.paymentClaimStatus !== 'FAILED' &&
    payment?.status !== 'FAILED'
  ) {
    return 'Order failed prior to payment completion; no payment charge failure is recorded.';
  }
  if (
    (order.orderStatus === 'CONFIRMED' ||
      order.orderStatus === 'PROCESSING' ||
      order.orderStatus === 'SHIPPED' ||
      order.orderStatus === 'OUT_FOR_DELIVERY' ||
      order.orderStatus === 'DELIVERED') &&
    (order.paymentStatus !== 'COMPLETED' || paymentLookup?.kind === 'not-found')
  ) {
    return 'Order lifecycle status does not by itself verify a synchronized Payment Service settlement.';
  }
  return null;
}

/**
 * Derives an honest, strictly non-fabricated lifecycle evaluation from `OrderService.ALLOWED_TRANSITIONS`
 * (`PENDING -> CONFIRMED -> PROCESSING -> SHIPPED -> OUT_FOR_DELIVERY -> DELIVERED`, plus terminal
 * `CANCELLED` and `FAILED` branches). Never fabricates intermediate timestamps or carrier metadata.
 */
export function evaluateOrderLifecycle(
  order: OrderDto,
  paymentLookup: PaymentLookupOutcome | null = null,
): OrderLifecycleEvaluation {
  const paymentDistinctNote = buildPaymentDistinctionNote(order, paymentLookup);

  if (!isKnownOrderStatus(order.orderStatus)) {
    const steps: OrderLifecycleStep[] = LINEAR_LIFECYCLE_STAGES.map((stage, idx) => ({
      id: stage.id,
      label: stage.label,
      status: 'unverified',
      timestamp: idx === 0 ? order.createdAt : null,
      note: idx === 0 && order.createdAt ? 'Placed in Order Service' : 'Not verified due to unrecognized status',
    }));

    return {
      supported: false,
      isTerminal: false,
      currentLabel: 'Status unrecognized',
      paymentDistinctNote,
      steps,
      terminalBranch: {
        kind: 'unrecognized',
        title: 'Unrecognized order lifecycle status',
        detail:
          'Order Service returned a status value not supported by this view. Refresh status or contact support before assuming fulfillment progress.',
      },
      trackingDisclosure: TRACKING_DISCLOSURE,
    };
  }

  if (order.orderStatus === 'CANCELLED') {
    const steps: OrderLifecycleStep[] = LINEAR_LIFECYCLE_STAGES.map((stage, idx) => {
      if (idx === 0) {
        return {
          id: stage.id,
          label: stage.label,
          status: 'completed',
          timestamp: order.createdAt,
          note: order.createdAt ? 'Placed in Order Service' : 'Placement timestamp unavailable',
        };
      }
      return {
        id: stage.id,
        label: stage.label,
        status: 'cancelled',
        timestamp: null,
        note: 'Not reached — order cancelled before fulfillment',
      };
    });

    return {
      supported: true,
      isTerminal: true,
      currentLabel: 'Cancelled',
      paymentDistinctNote,
      steps,
      terminalBranch: {
        kind: 'cancelled',
        title: 'Order cancelled',
        detail:
          order.inventoryStatus === 'RELEASED'
            ? 'This order was cancelled before fulfillment; reservation release is recorded on the order.'
            : 'This order was cancelled before fulfillment; inventory reservation release state is monitored separately.',
      },
      trackingDisclosure: TRACKING_DISCLOSURE,
    };
  }

  if (order.orderStatus === 'FAILED') {
    const hasPaymentFailureEvidence =
      order.paymentStatus === 'FAILED' ||
      order.paymentClaimStatus === 'FAILED' ||
      (paymentLookup?.kind === 'found' && paymentLookup.payment.status === 'FAILED');

    const steps: OrderLifecycleStep[] = LINEAR_LIFECYCLE_STAGES.map((stage, idx) => {
      if (idx === 0) {
        return {
          id: stage.id,
          label: stage.label,
          status: 'completed',
          timestamp: order.createdAt,
          note: order.createdAt ? 'Placed in Order Service' : 'Placement timestamp unavailable',
        };
      }
      return {
        id: stage.id,
        label: stage.label,
        status: 'failed',
        timestamp: null,
        note: 'Not reached — order terminated in Failed state',
      };
    });

    return {
      supported: true,
      isTerminal: true,
      currentLabel: 'Order failed',
      paymentDistinctNote,
      steps,
      terminalBranch: {
        kind: 'failed',
        title: hasPaymentFailureEvidence ? 'Order closed after payment failure' : 'Order failed',
        detail:
          order.failureReason ??
          (hasPaymentFailureEvidence
            ? 'Payment could not be completed and this order is closed.'
            : 'Order could not progress past reservation or validation checks.'),
      },
      trackingDisclosure: TRACKING_DISCLOSURE,
    };
  }

  const activeIndex = LINEAR_LIFECYCLE_STAGES.findIndex((s) => s.id === order.orderStatus);
  const steps: OrderLifecycleStep[] = LINEAR_LIFECYCLE_STAGES.map((stage, idx) => {
    let status: OrderLifecycleStepStatus;
    if (order.orderStatus === 'DELIVERED') {
      status = 'completed';
    } else if (idx < activeIndex) {
      status = 'completed';
    } else if (idx === activeIndex) {
      status = 'current';
    } else {
      status = 'upcoming';
    }

    return {
      id: stage.id,
      label: stage.label,
      status,
      timestamp: idx === 0 ? order.createdAt : null,
      note: buildLinearStageNote(stage.id, status, order, paymentLookup),
    };
  });

  const currentStage = LINEAR_LIFECYCLE_STAGES[activeIndex] ?? LINEAR_LIFECYCLE_STAGES[0];
  return {
    supported: true,
    isTerminal: order.orderStatus === 'DELIVERED',
    currentLabel: currentStage.label,
    paymentDistinctNote,
    steps,
    terminalBranch: null,
    trackingDisclosure: TRACKING_DISCLOSURE,
  };
}
