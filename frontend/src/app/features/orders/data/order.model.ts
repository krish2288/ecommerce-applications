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
  'FAILED',
  'RELEASED',
] as const;

export type KnownOrderInventoryStatus = (typeof ORDER_INVENTORY_STATUS_VALUES)[number];
export type OrderInventoryStatus = KnownOrderInventoryStatus | (string & {});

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
  readonly orderStatus: OrderStatus;
  readonly paymentStatus: OrderPaymentStatus;
  readonly inventoryStatus: OrderInventoryStatus;
  readonly shippingAddress: string;
  readonly failureReason: string | null;
  readonly items: readonly OrderItemDto[];
  readonly createdAt: string | null;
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
