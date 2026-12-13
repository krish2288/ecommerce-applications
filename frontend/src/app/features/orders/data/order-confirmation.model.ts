import { OrderDto } from './order.model';
import { PaymentDto, PaymentLookupOutcome } from '../../payments/data/payment.model';

export type ConfirmationClassificationKind =
  | 'confirmed'
  | 'historical-completed'
  | 'sync-pending'
  | 'reconciliation-required'
  | 'refund-related'
  | 'unpaid'
  | 'failed'
  | 'unknown-or-processing'
  | 'cancelled'
  | 'payment-unavailable';

export type ConfirmationBannerTone = 'success' | 'warning' | 'error' | 'neutral';

export interface ConfirmationMonetarySummary {
  readonly itemsSubtotal: number;
  readonly shippingAmount: number;
  readonly taxAmount: number;
  readonly orderTotal: number;
  readonly recordedPaymentAmount: number | null;
  readonly refundedAmount: number;
  readonly refundableBalance: number | null;
  readonly currency: string;
}

export interface OrderConfirmationEvaluation {
  readonly kind: ConfirmationClassificationKind;
  readonly tone: ConfirmationBannerTone;
  readonly eyebrow: string;
  readonly headline: string;
  readonly description: string;
  readonly simulationNote: string;
  readonly receiptPermitted: boolean;
  readonly printPermitted: boolean;
  readonly isFinalConfirmedReceipt: boolean;
  readonly markConfirmationComplete: boolean;
  readonly shouldPoll: boolean;
  readonly blockingReason: string | null;
  readonly monetary: ConfirmationMonetarySummary;
}

export type OrderConfirmationLoadState = 'idle' | 'invalid-id' | 'loading' | 'loaded' | 'error';

export interface OrderConfirmationSnapshot {
  readonly order: OrderDto;
  readonly paymentLookup: PaymentLookupOutcome;
  readonly payment: PaymentDto | null;
  readonly evaluation: OrderConfirmationEvaluation;
}
