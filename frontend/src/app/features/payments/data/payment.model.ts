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

export const SUPPORTED_TRANSACTION_TYPES = ['CHARGE', 'REFUND'] as const;
export const SUPPORTED_TRANSACTION_STATUSES = [
  'INITIATED',
  'PROCESSING',
  'SUCCEEDED',
  'FAILED',
  'UNKNOWN',
] as const;
export const SUPPORTED_REFUND_STATUSES = ['PENDING', 'COMPLETED', 'FAILED'] as const;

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

export interface ProcessPaymentRequestDto {
  readonly orderId: number;
  readonly amount: number;
  readonly currency: 'USD';
  readonly paymentMethod: SupportedPaymentMethod;
}

export interface RefundPaymentRequestDto {
  readonly amount: number | null;
  readonly reason: string;
  readonly idempotencyKey?: string;
}

export interface AdminRefundOperationLookupDto {
  readonly found: boolean;
  readonly usedOnDifferentPayment: boolean;
  readonly paymentId: number;
  readonly idempotencyKey: string;
  readonly refund: PaymentRefundDto | null;
}

export type AdminRefundSubmitOutcome =
  | {
      readonly kind: 'completed' | 'replayed';
      readonly httpStatus: 200 | 201;
      readonly message: string;
      readonly refund: PaymentRefundDto;
    }
  | {
      readonly kind: 'rejected';
      readonly httpStatus: 400 | 404 | 409 | 422;
      readonly errorCode: string | null;
      readonly message: string;
    }
  | {
      readonly kind: 'auth-error';
      readonly httpStatus: 401 | 403;
      readonly errorCode: string | null;
      readonly message: string;
    }
  | {
      readonly kind: 'ambiguous';
      readonly httpStatus: number | null;
      readonly errorCode: string | null;
      readonly message: string;
    };

export type PaymentProcessOutcome =
  | {
      readonly kind: 'settled';
      readonly httpStatus: 200 | 201;
      readonly idempotentReplay: boolean;
      readonly message: string;
      readonly payment: PaymentDto;
    }
  | {
      readonly kind: 'sync-pending';
      readonly httpStatus: 202;
      readonly message: string;
      readonly payment: PaymentDto;
    }
  | {
      readonly kind: 'conflict';
      readonly httpStatus: 409;
      readonly errorCode: string | null;
      readonly message: string;
    }
  | {
      readonly kind: 'auth-error';
      readonly httpStatus: 401 | 403;
      readonly errorCode: string | null;
      readonly message: string;
    }
  | {
      readonly kind: 'rejected';
      readonly httpStatus: 400 | 404;
      readonly errorCode: string | null;
      readonly message: string;
    }
  | {
      readonly kind: 'unavailable';
      readonly httpStatus: number | null;
      readonly errorCode: string | null;
      readonly message: string;
      readonly outcomeUnconfirmed: true;
    };

export interface PaymentConfirmationHandoff {
  readonly orderId: number;
  readonly orderNumber: string;
  readonly paymentReference: string;
  readonly routeCommands: readonly ['/orders', number, 'confirmation'];
}

export type PaymentLookupOutcome =
  | { readonly kind: 'found'; readonly payment: PaymentDto }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'forbidden'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string; readonly status: number | null };

export interface PaymentStatsDto {
  readonly totalPayments: number;
  readonly successfulPayments: number;
  readonly failedPayments: number;
  readonly pendingPayments: number;
  readonly refundedPayments: number;
}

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

/**
 * Identifies a pre-claim `INITIATED` payment attempt that was aborted prior to any
 * simulated provider execution. Never relies solely on `INITIATED` or
 * `eventDispatchStatus === 'NOT_REQUIRED'`; requires zero active/succeeded/unknown
 * transactions AND either a terminated order (`CANCELLED` / `FAILED`) or an
 * explicit pre-claim failure record with confirmed `NONE` claim status.
 */
export function isAbandonedPreClaimPayment(
  payment: PaymentDto,
  orderOrStatus?:
    | string
    | {
        readonly orderStatus: string;
        readonly paymentClaimStatus?: string | null;
      }
    | null,
): boolean {
  if (payment.status !== 'INITIATED') {
    return false;
  }

  const orderStatus =
    typeof orderOrStatus === 'string'
      ? orderOrStatus
      : orderOrStatus?.orderStatus ?? null;
  const claimStatus =
    typeof orderOrStatus === 'object' && orderOrStatus !== null
      ? orderOrStatus.paymentClaimStatus ?? null
      : null;

  const txs = Array.isArray(payment.transactions) ? payment.transactions : [];

  const hasNonFailedOrUnknownTx = txs.some(
    (tx) =>
      tx.status === 'SUCCEEDED' ||
      tx.status === 'PROCESSING' ||
      tx.status === 'INITIATED' ||
      tx.status === 'UNKNOWN',
  );
  if (hasNonFailedOrUnknownTx) {
    return false;
  }

  if (orderStatus === 'CANCELLED' || orderStatus === 'FAILED') {
    return true;
  }

  if (claimStatus !== null && claimStatus !== 'NONE') {
    return false;
  }

  return (
    payment.eventDispatchStatus === 'NOT_REQUIRED' &&
    Boolean(payment.failureReason?.trim()) &&
    txs.length > 0 &&
    txs.every((tx) => tx.status === 'FAILED')
  );
}
