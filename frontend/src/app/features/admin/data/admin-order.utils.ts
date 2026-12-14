import { Params } from '@angular/router';
import { PageResponse } from '../../../core/api/page-response.model';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderItemReservationStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  KnownOrderStatus,
  OrderDashboardStatsDto,
  OrderDto,
  OrderItemDto,
} from '../../orders/data/order.model';
import {
  ADMIN_ORDER_PAGE_SIZE_OPTIONS,
  AdminOrderBadgeInfo,
  AdminOrderLifecycleAction,
  AdminOrderLookupMode,
  AdminOrderQuery,
  AdminOrderStatsSummary,
  AdminOrderTransitionEvaluation,
  DEFAULT_ADMIN_ORDER_PAGE_SIZE,
  ParsedAdminOrderQueryResult,
  ValidatedAdminOrderPage,
} from './admin-order.model';

const VALID_LOOKUP_MODES = new Set<AdminOrderLookupMode>([
  'all',
  'order-number',
  'order-id',
  'customer-id',
]);

const ALLOWED_PAGE_SIZES = new Set<number>(ADMIN_ORDER_PAGE_SIZE_OPTIONS);
const CONSUMED_INVENTORY_FOR_FULFILLMENT = new Set(['CONFIRMED']);
const PAID_OR_POST_CONFIRM_STATUSES = new Set([
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function createDefaultAdminOrderQuery(): AdminOrderQuery {
  return {
    mode: 'all',
    q: '',
    page: 0,
    size: DEFAULT_ADMIN_ORDER_PAGE_SIZE,
  };
}

export function parseStrictPositiveOrderId(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return isPositiveSafeInt(raw) ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return isPositiveSafeInt(parsed) ? parsed : null;
}

export function isValidOrderNumberQuery(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 50 && /^[A-Za-z0-9-]+$/.test(trimmed);
}

export function parseAdminOrderQueryParams(params: Params): ParsedAdminOrderQueryResult {
  const rawMode = typeof params['mode'] === 'string' ? params['mode'].trim() : '';
  const rawQ = typeof params['q'] === 'string' ? params['q'].trim() : '';
  const rawPage = params['page'];
  const rawSize = params['size'];

  let needsNormalization = false;

  const mode: AdminOrderLookupMode = VALID_LOOKUP_MODES.has(rawMode as AdminOrderLookupMode)
    ? (rawMode as AdminOrderLookupMode)
    : 'all';
  if (rawMode !== '' && mode !== rawMode) {
    needsNormalization = true;
  }

  let q = rawQ.slice(0, 64);
  if (mode === 'all') {
    if (q.length > 0) {
      q = '';
      needsNormalization = true;
    }
  } else if (rawQ !== q) {
    needsNormalization = true;
  }

  let page = 0;
  if (rawPage !== undefined && rawPage !== null && String(rawPage).trim() !== '') {
    const parsedPage = Number(String(rawPage).trim());
    if (Number.isSafeInteger(parsedPage) && parsedPage >= 0) {
      page = parsedPage;
      if (String(parsedPage) !== String(rawPage).trim()) {
        needsNormalization = true;
      }
    } else {
      needsNormalization = true;
    }
  }

  let size = DEFAULT_ADMIN_ORDER_PAGE_SIZE;
  if (rawSize !== undefined && rawSize !== null && String(rawSize).trim() !== '') {
    const parsedSize = Number(String(rawSize).trim());
    if (Number.isSafeInteger(parsedSize) && ALLOWED_PAGE_SIZES.has(parsedSize)) {
      size = parsedSize;
      if (String(parsedSize) !== String(rawSize).trim()) {
        needsNormalization = true;
      }
    } else {
      needsNormalization = true;
    }
  }

  if ((mode === 'order-id' || mode === 'order-number') && page !== 0) {
    page = 0;
    needsNormalization = true;
  }

  return {
    query: { mode, q, page, size },
    needsNormalization,
  };
}

export function serializeAdminOrderQueryParams(query: AdminOrderQuery): Params {
  const result: Params = {};
  if (query.mode !== 'all') {
    result['mode'] = query.mode;
  }
  if (query.mode !== 'all' && query.q.trim().length > 0) {
    result['q'] = query.q.trim();
  }
  if (query.page > 0) {
    result['page'] = String(query.page);
  }
  if (query.size !== DEFAULT_ADMIN_ORDER_PAGE_SIZE) {
    result['size'] = String(query.size);
  }
  return result;
}

export function validateAdminOrderItem(raw: unknown): raw is OrderItemDto {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const item = raw as Partial<OrderItemDto>;
  return (
    isPositiveSafeInt(item.id) &&
    isPositiveSafeInt(item.productId) &&
    typeof item.productName === 'string' &&
    item.productName.trim().length > 0 &&
    (item.productSku === null || item.productSku === undefined || typeof item.productSku === 'string') &&
    isPositiveSafeInt(item.quantity) &&
    isFiniteNonNegativeNumber(item.unitPrice) &&
    isFiniteNonNegativeNumber(item.subtotal) &&
    typeof item.reservationStatus === 'string' &&
    item.reservationStatus.trim().length > 0
  );
}

export function validateAdminOrderDto(raw: unknown): raw is OrderDto {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const order = raw as Partial<OrderDto>;
  if (
    !isPositiveSafeInt(order.id) ||
    typeof order.orderNumber !== 'string' ||
    order.orderNumber.trim().length === 0 ||
    !isPositiveSafeInt(order.customerId) ||
    !isFiniteNonNegativeNumber(order.totalAmount) ||
    !isFiniteNonNegativeNumber(order.taxAmount) ||
    !isFiniteNonNegativeNumber(order.shippingAmount) ||
    !isFiniteNonNegativeNumber(order.finalAmount) ||
    typeof order.orderStatus !== 'string' ||
    order.orderStatus.trim().length === 0 ||
    typeof order.paymentStatus !== 'string' ||
    order.paymentStatus.trim().length === 0 ||
    typeof order.inventoryStatus !== 'string' ||
    order.inventoryStatus.trim().length === 0 ||
    typeof order.shippingAddress !== 'string' ||
    (order.failureReason !== null &&
      order.failureReason !== undefined &&
      typeof order.failureReason !== 'string') ||
    (order.createdAt !== null &&
      order.createdAt !== undefined &&
      typeof order.createdAt !== 'string') ||
    !Array.isArray(order.items)
  ) {
    return false;
  }

  for (const item of order.items) {
    if (!validateAdminOrderItem(item)) {
      return false;
    }
  }
  return true;
}

export function validateAdminOrderPage(
  raw: PageResponse<OrderDto> | null | undefined,
): ValidatedAdminOrderPage | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.content)) {
    return null;
  }
  if (
    !isNonNegativeSafeInt(raw.totalElements) ||
    !isNonNegativeSafeInt(raw.totalPages) ||
    !isNonNegativeSafeInt(raw.number) ||
    !isPositiveSafeInt(raw.size) ||
    raw.totalElements < raw.content.length
  ) {
    return null;
  }

  const seenIds = new Set<number>();
  for (const entry of raw.content) {
    if (!validateAdminOrderDto(entry) || seenIds.has(entry.id)) {
      return null;
    }
    seenIds.add(entry.id);
  }

  return {
    content: raw.content,
    totalElements: raw.totalElements,
    totalPages: raw.totalPages,
    number: raw.number,
    size: raw.size,
  };
}

export function validateAdminOrderStats(
  raw: OrderDashboardStatsDto | null | undefined,
): AdminOrderStatsSummary | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as unknown as Record<string, unknown>;
  const keys = [
    'totalOrders',
    'pendingOrders',
    'confirmedOrders',
    'processingOrders',
    'shippedOrders',
    'deliveredOrders',
    'cancelledOrders',
    'failedOrders',
  ] as const;

  for (const key of keys) {
    if (!isNonNegativeSafeInt(r[key])) {
      return null;
    }
  }

  const knownSum =
    raw.pendingOrders +
    raw.confirmedOrders +
    raw.processingOrders +
    raw.shippedOrders +
    raw.deliveredOrders +
    raw.cancelledOrders +
    raw.failedOrders;

  if (knownSum > raw.totalOrders) {
    return null;
  }

  return {
    totalOrders: raw.totalOrders,
    pendingOrders: raw.pendingOrders,
    confirmedOrders: raw.confirmedOrders,
    processingOrders: raw.processingOrders,
    shippedOrders: raw.shippedOrders,
    deliveredOrders: raw.deliveredOrders,
    cancelledOrders: raw.cancelledOrders,
    failedOrders: raw.failedOrders,
    unbucketedOrdersCount: raw.totalOrders - knownSum,
  };
}

export function describeAdminOrderStatus(order: OrderDto): AdminOrderBadgeInfo {
  if (!isKnownOrderStatus(order.orderStatus)) {
    return { label: `Unknown (${order.orderStatus})`, variant: 'neutral' };
  }
  switch (order.orderStatus) {
    case 'PENDING':
      return { label: 'Pending', variant: 'warning' };
    case 'CONFIRMED':
      return { label: 'Confirmed', variant: 'info' };
    case 'PROCESSING':
      return { label: 'Processing', variant: 'info' };
    case 'SHIPPED':
      return { label: 'Shipped', variant: 'info' };
    case 'OUT_FOR_DELIVERY':
      return { label: 'Out for Delivery', variant: 'info' };
    case 'DELIVERED':
      return { label: 'Delivered', variant: 'success' };
    case 'CANCELLED':
      return { label: 'Cancelled', variant: 'neutral' };
    case 'FAILED':
      return { label: 'Failed', variant: 'error' };
  }
}

export function describeAdminInventoryStatus(order: OrderDto): AdminOrderBadgeInfo {
  if (!isKnownOrderInventoryStatus(order.inventoryStatus)) {
    return { label: `Unknown (${order.inventoryStatus})`, variant: 'neutral' };
  }
  switch (order.inventoryStatus) {
    case 'PENDING':
      return { label: 'Reservation Pending', variant: 'warning' };
    case 'PARTIALLY_RESERVED':
      return { label: 'Partially Reserved', variant: 'warning' };
    case 'RESERVED':
      return { label: 'Reserved', variant: 'info' };
    case 'PARTIALLY_CONFIRMED':
      return { label: 'Partially Deducted', variant: 'warning' };
    case 'CONFIRMED':
      return { label: 'Deducted', variant: 'success' };
    case 'RELEASED':
      return { label: 'Released', variant: 'neutral' };
    case 'FAILED':
      return { label: 'Failed', variant: 'error' };
  }
}

export function describeAdminPaymentStatus(order: OrderDto): AdminOrderBadgeInfo {
  if (
    order.paymentClaimStatus !== undefined &&
    order.paymentClaimStatus !== null &&
    !isKnownOrderPaymentClaimStatus(order.paymentClaimStatus)
  ) {
    return { label: `Claim Unknown (${order.paymentClaimStatus})`, variant: 'warning' };
  }
  if (order.paymentClaimStatus === 'UNKNOWN') {
    return { label: 'Outcome Unconfirmed', variant: 'warning' };
  }
  if (order.paymentClaimStatus === 'ACTIVE') {
    return { label: 'Payment Claim Active', variant: 'warning' };
  }
  if (order.paymentClaimStatus === 'COMPLETED' && order.paymentStatus === 'PENDING') {
    return { label: 'Payment Sync Pending', variant: 'warning' };
  }
  if (order.paymentClaimStatus === 'FAILED' || order.paymentStatus === 'FAILED') {
    return { label: 'Payment Failed', variant: 'error' };
  }
  if (!isKnownOrderPaymentStatus(order.paymentStatus)) {
    return { label: `Unknown (${order.paymentStatus})`, variant: 'neutral' };
  }

  switch (order.paymentStatus) {
    case 'PENDING':
      return order.orderStatus === 'CANCELLED'
        ? { label: 'Unpaid — Cancelled', variant: 'neutral' }
        : order.orderStatus === 'FAILED'
          ? { label: 'Unpaid — Failed', variant: 'neutral' }
          : { label: 'Awaiting Payment', variant: 'warning' };
    case 'COMPLETED':
      return { label: 'Paid (Order Record)', variant: 'success' };
    case 'REFUNDED':
      return { label: 'Refunded', variant: 'neutral' };
    default:
      return { label: `Unknown (${order.paymentStatus})`, variant: 'neutral' };
  }
}

export function describeAdminReconciliationStatus(order: OrderDto): AdminOrderBadgeInfo | null {
  if (!order.reconciliationStatus || order.reconciliationStatus === 'NONE') {
    return null;
  }
  if (!isKnownOrderReconciliationStatus(order.reconciliationStatus)) {
    return { label: `Reconciliation: ${order.reconciliationStatus}`, variant: 'warning' };
  }
  return { label: 'Inventory Reconciliation Required', variant: 'error' };
}

export function describeItemReservationStatus(status: string): AdminOrderBadgeInfo {
  if (!isKnownOrderItemReservationStatus(status)) {
    return { label: status, variant: 'neutral' };
  }
  switch (status) {
    case 'PENDING':
      return { label: 'Pending', variant: 'warning' };
    case 'RESERVED':
      return { label: 'Reserved', variant: 'info' };
    case 'CONFIRMED':
      return { label: 'Deducted', variant: 'success' };
    case 'RELEASED':
      return { label: 'Released', variant: 'neutral' };
    case 'FAILED':
      return { label: 'Failed', variant: 'error' };
  }
}

function buildAdvanceAction(
  order: OrderDto,
  targetStatus: KnownOrderStatus,
  label: string,
  description: string,
  confirmationTitle: string,
  confirmationMessage: string,
  confirmLabel: string,
): AdminOrderLifecycleAction {
  return {
    kind: 'advance',
    targetStatus,
    label,
    variant: 'primary',
    description,
    confirmationTitle,
    confirmationMessage: `${confirmationMessage} Order ${order.orderNumber} will advance to ${targetStatus} and notify Customer #${order.customerId}.`,
    confirmLabel,
  };
}

/**
 * Evaluates authoritative admin status actions directly against OrderService preconditions.
 */
export function evaluateAdminOrderTransitions(
  order: OrderDto,
  hasUnresolvedMutation: boolean,
): AdminOrderTransitionEvaluation {
  const paidOrPostConfirm =
    PAID_OR_POST_CONFIRM_STATUSES.has(order.orderStatus) ||
    order.paymentStatus === 'COMPLETED' ||
    order.paymentClaimStatus === 'COMPLETED' ||
    order.inventoryStatus === 'CONFIRMED' ||
    order.inventoryStatus === 'PARTIALLY_CONFIRMED';

  const reconciliationBlocked =
    order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED';

  if (hasUnresolvedMutation) {
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: paidOrPostConfirm,
      reconciliationBlocked,
      blockedReason:
        'A recent status update is awaiting confirmation. Verify current order status before taking another action.',
    };
  }

  if (order.orderStatus === 'DELIVERED') {
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: true,
      reconciliationBlocked,
      blockedReason: 'Order lifecycle is complete (Delivered).',
    };
  }

  if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'FAILED') {
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: false,
      reconciliationBlocked,
      blockedReason:
        order.orderStatus === 'CANCELLED'
          ? 'This order has been cancelled.'
          : 'This order terminated in a failed state.',
    };
  }

  const activeOrUnknownClaim =
    order.paymentClaimStatus === 'ACTIVE' || order.paymentClaimStatus === 'UNKNOWN';

  if (order.orderStatus === 'PENDING') {
    let nextStep: AdminOrderLifecycleAction | null = null;
    let cancelAction: AdminOrderLifecycleAction | null = null;
    let blockedReason: string | null = null;

    if (
      order.paymentStatus === 'COMPLETED' &&
      order.inventoryStatus === 'RESERVED' &&
      !activeOrUnknownClaim &&
      !reconciliationBlocked
    ) {
      nextStep = buildAdvanceAction(
        order,
        'CONFIRMED',
        'Confirm Order',
        'Payment completed and inventory reserved; confirm order for fulfillment.',
        'Confirm Paid Order',
        'Confirming marks this order ready for warehouse processing.',
        'Confirm Order',
      );
    }

    if (activeOrUnknownClaim) {
      blockedReason =
        order.paymentClaimStatus === 'ACTIVE'
          ? 'A customer payment attempt is currently active. Cancellation and manual progression are locked.'
          : 'A customer payment outcome is unconfirmed. Cancellation and manual progression are locked until reconciled.';
    } else if (
      (order.paymentStatus === 'PENDING' || order.paymentStatus === 'FAILED') &&
      order.paymentClaimStatus !== 'COMPLETED' &&
      order.inventoryStatus !== 'CONFIRMED' &&
      order.inventoryStatus !== 'PARTIALLY_CONFIRMED'
    ) {
      cancelAction = {
        kind: 'cancel',
        targetStatus: 'CANCELLED',
        label: 'Cancel Unpaid Order',
        variant: 'danger',
        description: 'Terminates this unpaid order and releases any reserved inventory.',
        confirmationTitle: 'Cancel Unpaid Order',
        confirmationMessage: `Are you sure you want to cancel unpaid order ${order.orderNumber} for Customer #${order.customerId}? Reserved or pending inventory allocations will be released and the customer will be notified.`,
        confirmLabel: 'Cancel Order',
      };
      if (!nextStep) {
        blockedReason =
          order.paymentStatus === 'FAILED'
            ? 'Payment failed; this order cannot be advanced to fulfillment.'
            : 'Awaiting customer payment before fulfillment progression can begin.';
      }
    } else if (!nextStep) {
      blockedReason = reconciliationBlocked
        ? 'Inventory reconciliation is required before advancing this order.'
        : 'Order preconditions for confirmation are not yet met.';
    }

    return {
      nextStep,
      cancelAction,
      paidCancelBlocked: paidOrPostConfirm,
      reconciliationBlocked,
      blockedReason,
    };
  }

  // Fulfillment stages: CONFIRMED -> PROCESSING -> SHIPPED -> OUT_FOR_DELIVERY -> DELIVERED
  if (reconciliationBlocked) {
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: paidOrPostConfirm,
      reconciliationBlocked: true,
      blockedReason:
        'Inventory reconciliation is required before advancing fulfillment.',
    };
  }

  if (order.paymentStatus !== 'COMPLETED') {
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: paidOrPostConfirm,
      reconciliationBlocked: false,
      blockedReason:
        order.paymentStatus === 'REFUNDED'
          ? 'Fulfillment advancement is disabled because payment has been refunded.'
          : 'Fulfillment advancement requires completed payment.',
    };
  }

  if (activeOrUnknownClaim) {
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: paidOrPostConfirm,
      reconciliationBlocked: false,
      blockedReason: 'Fulfillment advancement is blocked while a payment outcome is unconfirmed.',
    };
  }

  if (!CONSUMED_INVENTORY_FOR_FULFILLMENT.has(order.inventoryStatus)) {
    const blockedReason =
      order.inventoryStatus === 'RESERVED'
        ? 'Waiting for inventory confirmation. Physical stock deduction has not completed yet.'
        : order.inventoryStatus === 'PARTIALLY_CONFIRMED'
          ? 'Waiting for inventory confirmation. Only part of the order stock has been deducted so far.'
          : `Fulfillment cannot advance while inventory status is ${order.inventoryStatus}.`;
    return {
      nextStep: null,
      cancelAction: null,
      paidCancelBlocked: paidOrPostConfirm,
      reconciliationBlocked: false,
      blockedReason,
    };
  }

  let nextStep: AdminOrderLifecycleAction | null = null;
  switch (order.orderStatus) {
    case 'CONFIRMED':
      nextStep = buildAdvanceAction(
        order,
        'PROCESSING',
        'Mark as Processing',
        'Begin warehouse picking and packing for this confirmed order.',
        'Advance to Processing',
        'Warehouse fulfillment preparation is underway.',
        'Mark Processing',
      );
      break;
    case 'PROCESSING':
      nextStep = buildAdvanceAction(
        order,
        'SHIPPED',
        'Mark as Shipped',
        'Record carrier dispatch from fulfillment center.',
        'Mark Order Shipped',
        'Confirm shipment dispatch.',
        'Mark Shipped',
      );
      break;
    case 'SHIPPED':
      nextStep = buildAdvanceAction(
        order,
        'OUT_FOR_DELIVERY',
        'Mark Out for Delivery',
        'Record final-mile courier dispatch to the customer destination.',
        'Mark Out for Delivery',
        'Confirm courier out-for-delivery dispatch.',
        'Mark Out for Delivery',
      );
      break;
    case 'OUT_FOR_DELIVERY':
      nextStep = buildAdvanceAction(
        order,
        'DELIVERED',
        'Mark as Delivered',
        'Complete order lifecycle upon confirmed delivery.',
        'Mark Order Delivered',
        'Confirm final customer delivery.',
        'Mark Delivered',
      );
      break;
  }

  return {
    nextStep,
    cancelAction: null,
    paidCancelBlocked: true,
    reconciliationBlocked: false,
    blockedReason: nextStep ? null : `No valid transitions from ${order.orderStatus}.`,
  };
}
