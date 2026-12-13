import { OrderConfirmationEvaluation } from '../../orders/data/order-confirmation.model';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentDto, PaymentRefundDto } from './payment.model';

export const DEFAULT_PAYMENT_HISTORY_PAGE = 0;
export const DEFAULT_PAYMENT_HISTORY_SIZE = 10;
export const ALLOWED_PAYMENT_HISTORY_SIZES = [5, 10, 20, 50] as const;

export type AllowedPaymentHistorySize = (typeof ALLOWED_PAYMENT_HISTORY_SIZES)[number];

export interface PaymentHistoryQuery {
  readonly page: number;
  readonly size: AllowedPaymentHistorySize;
}

export interface ParsedPaymentHistoryQuery {
  readonly query: PaymentHistoryQuery;
  readonly needsNormalization: boolean;
}

export type PaymentHistoryLoadState = 'idle' | 'loading' | 'loaded' | 'empty' | 'error';

export type PaymentBadgeVariant = 'success' | 'warning' | 'error' | 'info' | 'neutral';

export interface PaymentHistoryBadge {
  readonly label: string;
  readonly variant: PaymentBadgeVariant;
}

export interface PaymentMonetarySummary {
  readonly originalAmount: number;
  readonly amountLabel: string;
  readonly settledAmount: number | null;
  readonly settledAmountText: string;
  readonly refundedAmount: number;
  readonly refundableBalance: number;
  readonly currency: string;
  readonly hasRefundActivity: boolean;
  readonly isMonetaryConsistent: boolean;
}

export interface PaymentAttentionNotice {
  readonly variant: 'warning' | 'error' | 'info';
  readonly message: string;
}

export type PaymentHistorySecondaryActionKind = 'view-receipt' | 'check-status';

export interface PaymentHistorySecondaryAction {
  readonly kind: PaymentHistorySecondaryActionKind;
  readonly label: string;
  readonly route: readonly (string | number)[];
}

export interface PaymentHistoryCardViewModel {
  readonly payment: PaymentDto;
  readonly statusBadge: PaymentHistoryBadge;
  readonly syncBadge: PaymentHistoryBadge | null;
  readonly methodLabel: string;
  readonly monetary: PaymentMonetarySummary;
  readonly transactionTimestamp: string | null;
  readonly transactionTimestampLabel: string;
  readonly attemptCount: number;
  readonly refundCount: number;
  readonly attentionNotice: PaymentAttentionNotice | null;
  readonly secondaryAction: PaymentHistorySecondaryAction | null;
}

export type PaymentDetailLoadState = 'idle' | 'loading' | 'loaded' | 'invalid-id' | 'error';

export interface PaymentDetailOrderContext {
  readonly status: 'verified' | 'unavailable' | 'not-found' | 'forbidden' | 'mismatch';
  readonly order: OrderDto | null;
  readonly confirmationEval: OrderConfirmationEvaluation | null;
  readonly errorMessage: string | null;
}

export interface PaymentDetailRefundSyncState {
  readonly status: 'embedded' | 'verified' | 'unavailable' | 'contradictory';
  readonly refunds: readonly PaymentRefundDto[];
  readonly refundAmountsVerified: boolean;
  readonly notice: string | null;
}
