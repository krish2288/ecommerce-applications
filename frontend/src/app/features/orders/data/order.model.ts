export const ORDER_STATUS_VALUES = [
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'FAILED',
] as const;

export type KnownOrderStatus = (typeof ORDER_STATUS_VALUES)[number];
export type OrderStatus = KnownOrderStatus | (string & {});

export const ORDER_PAYMENT_STATUS_VALUES = [
  'PENDING',
  'COMPLETED',
  'FAILED',
  'REFUNDED',
] as const;

export type KnownOrderPaymentStatus = (typeof ORDER_PAYMENT_STATUS_VALUES)[number];
export type OrderPaymentStatus = KnownOrderPaymentStatus | (string & {});

export const ORDER_INVENTORY_STATUS_VALUES = [
  'PENDING',
  'RESERVED',
  'PARTIALLY_RESERVED',
  'PARTIALLY_CONFIRMED',
  'CONFIRMED',
  'FAILED',
  'RELEASED',
] as const;

export type KnownOrderInventoryStatus = (typeof ORDER_INVENTORY_STATUS_VALUES)[number];
export type OrderInventoryStatus = KnownOrderInventoryStatus | (string & {});

export const ORDER_PAYMENT_CLAIM_STATUS_VALUES = [
  'NONE',
  'ACTIVE',
  'COMPLETED',
  'FAILED',
  'UNKNOWN',
] as const;

export type KnownOrderPaymentClaimStatus = (typeof ORDER_PAYMENT_CLAIM_STATUS_VALUES)[number];
export type OrderPaymentClaimStatus = KnownOrderPaymentClaimStatus | (string & {});

export const ORDER_RECONCILIATION_STATUS_VALUES = [
  'NONE',
  'INVENTORY_RECONCILIATION_REQUIRED',
] as const;

export type KnownOrderReconciliationStatus = (typeof ORDER_RECONCILIATION_STATUS_VALUES)[number];
export type OrderReconciliationStatus = KnownOrderReconciliationStatus | (string & {});

export const ORDER_ITEM_RESERVATION_STATUS_VALUES = [
  'PENDING',
  'RESERVED',
  'FAILED',
  'RELEASED',
  'CONFIRMED',
] as const;

export type KnownOrderItemReservationStatus = (typeof ORDER_ITEM_RESERVATION_STATUS_VALUES)[number];
export type OrderItemReservationStatus = KnownOrderItemReservationStatus | (string & {});

export interface OrderItemRequestDto {
  readonly productId: number;
  readonly quantity: number;
}

export interface CreateOrderRequestDto {
  readonly shippingAddress: string;
  readonly items?: readonly OrderItemRequestDto[];
}

export interface UpdateOrderStatusRequestDto {
  readonly orderStatus: KnownOrderStatus;
}

export interface OrderItemDto {
  readonly id: number;
  readonly productId: number;
  readonly productName: string;
  readonly productSku: string | null;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly subtotal: number;
  readonly reservationStatus: OrderItemReservationStatus;
}

export interface OrderDto {
  readonly id: number;
  readonly orderNumber: string;
  readonly customerId: number;
  readonly totalAmount: number;
  readonly taxAmount: number;
  readonly shippingAmount: number;
  readonly finalAmount: number;
  readonly currency?: string | null;
  readonly orderStatus: OrderStatus;
  readonly paymentStatus: OrderPaymentStatus;
  readonly paymentClaimStatus?: OrderPaymentClaimStatus | null;
  readonly inventoryStatus: OrderInventoryStatus;
  readonly reconciliationStatus?: OrderReconciliationStatus | null;
  readonly shippingAddress: string;
  readonly failureReason: string | null;
  readonly items: readonly OrderItemDto[];
  readonly createdAt: string | null;
}

export interface OrderDashboardStatsDto {
  readonly totalOrders: number;
  readonly pendingOrders: number;
  readonly confirmedOrders: number;
  readonly processingOrders: number;
  readonly shippedOrders: number;
  readonly deliveredOrders: number;
  readonly cancelledOrders: number;
  readonly failedOrders: number;
}

export function isKnownOrderStatus(value: string): value is KnownOrderStatus {
  return (ORDER_STATUS_VALUES as readonly string[]).includes(value);
}

export function isKnownOrderPaymentStatus(value: string): value is KnownOrderPaymentStatus {
  return (ORDER_PAYMENT_STATUS_VALUES as readonly string[]).includes(value);
}

export function isKnownOrderInventoryStatus(value: string): value is KnownOrderInventoryStatus {
  return (ORDER_INVENTORY_STATUS_VALUES as readonly string[]).includes(value);
}

export function isKnownOrderItemReservationStatus(
  value: string,
): value is KnownOrderItemReservationStatus {
  return (ORDER_ITEM_RESERVATION_STATUS_VALUES as readonly string[]).includes(value);
}

export function isKnownOrderPaymentClaimStatus(
  value: unknown,
): value is KnownOrderPaymentClaimStatus {
  return (
    typeof value === 'string' &&
    (ORDER_PAYMENT_CLAIM_STATUS_VALUES as readonly string[]).includes(value)
  );
}

export function isKnownOrderReconciliationStatus(
  value: unknown,
): value is KnownOrderReconciliationStatus {
  return (
    typeof value === 'string' &&
    (ORDER_RECONCILIATION_STATUS_VALUES as readonly string[]).includes(value)
  );
}

/**
 * Verified backend allowlists for pre-payment and unpaid customer self-cancellation
 * derived from `PaymentService.validateOrderEligibility` and `Order.java`.
 */
export const PAYMENT_ELIGIBLE_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set(['PENDING']);
export const PAYMENT_ELIGIBLE_PAYMENT_STATUSES: ReadonlySet<OrderPaymentStatus> = new Set([
  'PENDING',
]);
export const PAYMENT_ELIGIBLE_INVENTORY_STATUSES: ReadonlySet<OrderInventoryStatus> = new Set([
  'RESERVED',
]);

export const SELF_CANCEL_ELIGIBLE_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set(['PENDING']);
export const SELF_CANCEL_ELIGIBLE_PAYMENT_STATUSES: ReadonlySet<OrderPaymentStatus> = new Set([
  'PENDING',
  'FAILED',
]);
export const SELF_CANCEL_ELIGIBLE_PAYMENT_CLAIM_STATUSES: ReadonlySet<OrderPaymentClaimStatus> =
  new Set(['NONE']);
export const SELF_CANCEL_ELIGIBLE_RECONCILIATION_STATUSES: ReadonlySet<OrderReconciliationStatus> =
  new Set(['NONE']);
export const SELF_CANCEL_ELIGIBLE_INVENTORY_STATUSES: ReadonlySet<OrderInventoryStatus> = new Set([
  'RESERVED',
]);
