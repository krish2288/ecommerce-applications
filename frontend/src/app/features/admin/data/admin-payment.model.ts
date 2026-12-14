import { OrderDto } from '../../orders/data/order.model';
import {
  PaymentHistoryBadge,
  PaymentMonetarySummary,
} from '../../payments/data/payment-history.model';
import { KnownPaymentRecordStatus, PaymentStatsDto } from '../../payments/data/payment.model';

export const ADMIN_PAYMENT_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
export type AdminPaymentPageSize = (typeof ADMIN_PAYMENT_PAGE_SIZE_OPTIONS)[number];
export const DEFAULT_ADMIN_PAYMENT_PAGE_SIZE: AdminPaymentPageSize = 20;

export type AdminPaymentLookupMode =
  | 'all'
  | 'status'
  | 'payment-id'
  | 'order-id'
  | 'customer-id';

export interface AdminPaymentQuery {
  readonly mode: AdminPaymentLookupMode;
  readonly status: KnownPaymentRecordStatus | null;
  readonly q: string;
  readonly page: number;
  readonly size: AdminPaymentPageSize;
}

export interface ParsedAdminPaymentQuery {
  readonly query: AdminPaymentQuery;
  readonly needsNormalization: boolean;
}

export interface AdminPaymentStatsSummary extends PaymentStatsDto {
  /**
   * Combined count for statuses omitted from the backend `/api/payments/stats` buckets
   * (`UNKNOWN`, `REFUND_PENDING`, `REFUND_FAILED`), computed as `totalPayments - sum(4 named buckets)`
   * only when the sum does not exceed `totalPayments`.
   */
  readonly unbucketedPaymentsCount: number | null;
  readonly isBucketTotalConsistent: boolean;
}

export type AdminPaymentOrderLinkStatus =
  | 'idle'
  | 'loading'
  | 'verified'
  | 'not-found'
  | 'forbidden'
  | 'unavailable'
  | 'mismatch';

export interface AdminPaymentOrderVerification {
  readonly status: AdminPaymentOrderLinkStatus;
  readonly order: OrderDto | null;
  readonly message: string | null;
  readonly hasRefundToOrderDivergence: boolean;
  readonly isInventoryDeducted: boolean;
  readonly linkedOrderPaymentBadge: PaymentHistoryBadge | null;
}

export interface AdminPaymentAttentionItem {
  readonly severity: 'error' | 'warning' | 'info';
  readonly title: string;
  readonly message: string;
}

export interface AdminRefundTotalsBreakdown {
  readonly isValid: boolean;
  readonly invalidReason: string | null;
  readonly completedCents: number | null;
  readonly pendingCents: number | null;
  readonly failedCents: number | null;
  readonly completedCount: number;
  readonly pendingCount: number;
  readonly failedCount: number;
}

export interface AdminPaymentMonetaryView {
  readonly base: PaymentMonetarySummary;
  readonly showNumericRefundableBalance: boolean;
  readonly isSettledPayment: boolean;
  readonly isMonetaryConsistent: boolean;
  readonly listBalanceLabel: string;
  readonly mobileBalanceLabel: string;
  readonly mobileBalanceValue: string;
  readonly detailBalanceLabel: string;
  readonly detailBalanceDisplay: string;
  readonly eligibilityDisclosure: string;
}

export interface AdminTransactionLedgerVerification {
  readonly status: 'empty' | 'verified' | 'invalid';
  readonly count: number;
  readonly message: string | null;
}

export type AdminRefundMode = 'partial' | 'full';

export interface AdminRefundEligibility {
  readonly eligible: boolean;
  readonly canPartialRefund: boolean;
  readonly canFullRefund: boolean;
  readonly remainingBalanceCents: number | null;
  readonly originalAmountCents: number | null;
  readonly refundedAmountCents: number | null;
  readonly hasPriorFailedRefund: boolean;
  readonly reason: string | null;
}

export interface AdminRefundMutationNotice {
  readonly kind: 'success' | 'info' | 'warning' | 'error';
  readonly message: string;
}
