import { resolveProductMedia } from '../../catalog/data/product.model';
import { OrderDto, OrderItemDto } from './order.model';
import { evaluatePaymentEligibility } from './order-status.utils';
import {
  OrderHistoryActionTarget,
  OrderHistoryAttentionNotice,
  OrderHistoryCardViewModel,
  OrderHistoryItemsSummary,
  OrderHistoryStatusBadge,
} from './order-history.model';

const CONFIRMATION_ELIGIBLE_ORDER_STATUSES: ReadonlySet<string> = new Set([
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);

export function describeOrderLifecycleForHistory(order: OrderDto): OrderHistoryStatusBadge {
  if (order.orderStatus === 'PENDING') {
    if (order.paymentClaimStatus === 'COMPLETED') {
      return { label: 'Pending order sync', variant: 'warning' };
    }
    if (order.paymentClaimStatus === 'ACTIVE') {
      return { label: 'Pending payment completion', variant: 'warning' };
    }
    if (order.paymentClaimStatus === 'UNKNOWN') {
      return { label: 'Pending reconciliation', variant: 'warning' };
    }
    if (order.paymentClaimStatus === 'FAILED' || order.paymentStatus === 'FAILED') {
      return { label: 'Order closure pending', variant: 'error' };
    }
    if (order.inventoryStatus === 'FAILED') {
      return { label: 'Reservation failed', variant: 'error' };
    }
    return { label: 'Pending confirmation', variant: 'warning' };
  }

  switch (order.orderStatus) {
    case 'CONFIRMED':
      return { label: 'Order confirmed', variant: 'success' };
    case 'PROCESSING':
      return { label: 'Order processing', variant: 'info' };
    case 'SHIPPED':
      return { label: 'Shipped', variant: 'info' };
    case 'OUT_FOR_DELIVERY':
      return { label: 'Out for delivery', variant: 'info' };
    case 'DELIVERED':
      return { label: 'Delivered', variant: 'success' };
    case 'CANCELLED':
      return { label: 'Cancelled', variant: 'neutral' };
    case 'FAILED':
      return { label: 'Order failed', variant: 'error' };
    default:
      return { label: 'Status unrecognized', variant: 'neutral' };
  }
}

export function describeOrderPaymentForHistory(order: OrderDto): OrderHistoryStatusBadge {
  if (order.paymentClaimStatus === 'UNKNOWN') {
    return { label: 'Payment outcome unconfirmed', variant: 'warning' };
  }
  if (order.paymentClaimStatus === 'ACTIVE') {
    return { label: 'Payment attempt in progress', variant: 'warning' };
  }
  if (order.paymentClaimStatus === 'COMPLETED' && order.paymentStatus === 'PENDING') {
    return {
      label: 'Payment recorded — order synchronization pending',
      variant: 'warning',
    };
  }
  if (order.paymentClaimStatus === 'FAILED' || order.paymentStatus === 'FAILED') {
    return { label: 'Payment failed', variant: 'error' };
  }

  switch (order.paymentStatus) {
    case 'PENDING':
      if (order.orderStatus === 'FAILED') {
        return { label: 'No charge recorded', variant: 'neutral' };
      }
      if (order.orderStatus === 'CANCELLED') {
        return { label: 'Unpaid — cancelled', variant: 'neutral' };
      }
      return { label: 'Awaiting payment', variant: 'warning' };
    case 'COMPLETED':
      return { label: 'Paid (order record)', variant: 'success' };
    case 'REFUNDED':
      return { label: 'Refunded', variant: 'neutral' };
    default:
      return { label: 'Payment status unrecognized', variant: 'neutral' };
  }
}

export function resolveOrderAttentionNotice(order: OrderDto): OrderHistoryAttentionNotice | null {
  if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
    return {
      variant: 'warning',
      message: 'Order processing requires review — stock synchronization needs reconciliation.',
    };
  }
  if (order.paymentClaimStatus === 'UNKNOWN') {
    return {
      variant: 'warning',
      message:
        'Payment outcome unconfirmed. Check payment status before attempting any new charge.',
    };
  }
  if (order.paymentClaimStatus === 'ACTIVE') {
    return {
      variant: 'warning',
      message: 'A payment attempt is currently active for this order.',
    };
  }
  if (order.paymentClaimStatus === 'FAILED' || order.paymentStatus === 'FAILED') {
    if (order.inventoryStatus === 'RESERVED' || order.inventoryStatus === 'PENDING') {
      return {
        variant: 'error',
        message: 'Payment failed. Reserved inventory release is still synchronizing.',
      };
    }
    return {
      variant: 'error',
      message: order.failureReason ?? 'Payment failed for this order.',
    };
  }
  if (order.orderStatus === 'FAILED') {
    return {
      variant: 'error',
      message:
        order.failureReason ??
        'Order could not be completed due to reservation or fulfillment checks.',
    };
  }
  if (order.orderStatus === 'PENDING' && order.inventoryStatus === 'FAILED') {
    return {
      variant: 'error',
      message: order.failureReason ?? 'Inventory could not be reserved for this order.',
    };
  }
  if (
    order.orderStatus === 'PENDING' &&
    order.paymentStatus === 'PENDING' &&
    order.inventoryStatus === 'PENDING' &&
    (!order.paymentClaimStatus || order.paymentClaimStatus === 'NONE')
  ) {
    return {
      variant: 'info',
      message: 'Awaiting inventory reservation confirmation.',
    };
  }
  return null;
}

export function resolveOrderHistoryAction(
  order: OrderDto,
  expectedCustomerId: number | null = order.customerId,
): OrderHistoryActionTarget {
  const potentiallyPaid =
    order.paymentStatus === 'COMPLETED' ||
    order.paymentStatus === 'REFUNDED' ||
    order.paymentClaimStatus === 'COMPLETED' ||
    CONFIRMATION_ELIGIBLE_ORDER_STATUSES.has(order.orderStatus);

  if (potentiallyPaid) {
    return {
      kind: 'view-confirmation',
      label: 'View Confirmation & Receipt',
      route: ['/orders', order.id, 'confirmation'],
      isPrimary: true,
    };
  }

  if (order.paymentClaimStatus === 'UNKNOWN' || order.paymentClaimStatus === 'ACTIVE') {
    return {
      kind: 'payment-status',
      label: 'Check Payment Status',
      route: ['/checkout/payment', order.id],
      isPrimary: false,
    };
  }

  const eligibility = evaluatePaymentEligibility(order, expectedCustomerId, {
    baselineMissing: false,
  });

  if (eligibility.eligible) {
    return {
      kind: 'review-order',
      label: 'Review & Pay Order',
      route: ['/checkout/order', order.id],
      isPrimary: true,
    };
  }

  return {
    kind: 'status-only',
    label: 'View Order Details',
    route: ['/account/orders', order.id],
    isPrimary: false,
  };
}

export function summarizeOrderItems(order: OrderDto): OrderHistoryItemsSummary {
  const items: readonly OrderItemDto[] = Array.isArray(order.items) ? order.items : [];
  if (items.length === 0) {
    return {
      hasEmbeddedItems: false,
      lineCount: 0,
      totalUnits: 0,
      previewItems: [],
      remainingLinesCount: 0,
    };
  }

  let totalUnits = 0;
  for (const item of items) {
    if (typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0) {
      totalUnits += Math.trunc(item.quantity);
    }
  }

  const previewItems = items.slice(0, 2).map((item) => ({
    item,
    imageSrc: resolveProductMedia({ sku: item.productSku ?? '', imageUrl: null }).src,
  }));

  return {
    hasEmbeddedItems: true,
    lineCount: items.length,
    totalUnits,
    previewItems,
    remainingLinesCount: Math.max(0, items.length - previewItems.length),
  };
}

export function mapOrderToHistoryCard(
  order: OrderDto,
  expectedCustomerId: number | null = order.customerId,
): OrderHistoryCardViewModel {
  return {
    order,
    lifecycleBadge: describeOrderLifecycleForHistory(order),
    paymentBadge: describeOrderPaymentForHistory(order),
    attentionNotice: resolveOrderAttentionNotice(order),
    itemsSummary: summarizeOrderItems(order),
    primaryAction: resolveOrderHistoryAction(order, expectedCustomerId),
  };
}
