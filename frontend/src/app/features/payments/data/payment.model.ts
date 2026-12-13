export const PAYMENT_RECORD_STATUS_VALUES = [
  'INITIATED',
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'UNKNOWN',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'REFUND_FAILED',
] as const;

export type KnownPaymentRecordStatus = (typeof PAYMENT_RECORD_STATUS_VALUES)[number];
export type PaymentRecordStatus = KnownPaymentRecordStatus | (string & {});

export const ALL_BACKEND_PAYMENT_METHODS = [
  'CARD',
  'UPI',
  'NET_BANKING',
  'CASH_ON_DELIVERY',
] as const;

export type BackendPaymentMethod = (typeof ALL_BACKEND_PAYMENT_METHODS)[number];

/**
 * Only verified immediate simulated payment methods are exposed to customers in Phase 9.9.1.
 * `CASH_ON_DELIVERY` lacks a genuine deferred payment/fulfillment backend lifecycle.
 */
export const SUPPORTED_IMMEDIATE_PAYMENT_METHODS = ['CARD', 'UPI', 'NET_BANKING'] as const;
export type SupportedPaymentMethod = (typeof SUPPORTED_IMMEDIATE_PAYMENT_METHODS)[number];

export const PAYMENT_EVENT_DISPATCH_STATUS_VALUES = [
  'PENDING',
  'SENT',
  'FAILED',
  'NOT_REQUIRED',
] as const;

export type KnownPaymentEventDispatchStatus =
  (typeof PAYMENT_EVENT_DISPATCH_STATUS_VALUES)[number];
export type PaymentEventDispatchStatus = KnownPaymentEventDispatchStatus | (string & {});

export interface PaymentTransactionDto {
  readonly id: number;
  readonly transactionReference: string;
  readonly gatewayTransactionId: string | null;
  readonly transactionType: string;
  readonly attemptNumber: number;
  readonly amount: number;
  readonly currency: string;
  readonly paymentMethod: string;
  readonly status: string;
  readonly simulated: boolean;
  readonly failureReason: string | null;
  readonly createdAt: string | null;
}

export interface PaymentRefundDto {
  readonly id: number;
  readonly refundReference: string;
  readonly paymentId: number | null;
  readonly orderId: number;
  readonly amount: number;
  readonly currency: string;
  readonly status: string;
  readonly reason: string;
  readonly gatewayRefundId: string | null;
  readonly simulated: boolean;
  readonly failureReason: string | null;
  readonly createdAt: string | null;
}

export interface PaymentDto {
  readonly id: number;
  readonly paymentReference: string;
  readonly orderId: number;
  readonly customerId: number;
  readonly amount: number;
  readonly currency: string;
  readonly refundedAmount: number;
  readonly refundableBalance: number;
  readonly paymentMethod: BackendPaymentMethod | (string & {});
  readonly status: PaymentRecordStatus;
  readonly gatewayTransactionId: string | null;
  readonly simulated: boolean;
  readonly provider: string | null;
  readonly eventDispatchStatus: PaymentEventDispatchStatus | null;
  readonly eventError: string | null;
  readonly transactionDate: string | null;
  readonly failureReason: string | null;
  readonly createdAt: string | null;
  readonly transactions: readonly PaymentTransactionDto[];
  readonly refunds: readonly PaymentRefundDto[];
}

export type PaymentLookupOutcome =
  | { readonly kind: 'found'; readonly payment: PaymentDto }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'forbidden'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string; readonly status: number | null };

export function isKnownPaymentRecordStatus(
  value: string,
): value is KnownPaymentRecordStatus {
  return (PAYMENT_RECORD_STATUS_VALUES as readonly string[]).includes(value);
}

export function isSupportedPaymentMethod(
  value: unknown,
): value is SupportedPaymentMethod {
  return (
    typeof value === 'string' &&
    (SUPPORTED_IMMEDIATE_PAYMENT_METHODS as readonly string[]).includes(value)
  );
}

export function isKnownEventDispatchStatus(
  value: string | null | undefined,
): value is KnownPaymentEventDispatchStatus {
  return (
    typeof value === 'string' &&
    (PAYMENT_EVENT_DISPATCH_STATUS_VALUES as readonly string[]).includes(value)
  );
}
