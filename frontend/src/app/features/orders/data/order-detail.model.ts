import { OrderDto, OrderInventoryStatus, OrderPaymentStatus, OrderStatus } from './order.model';
import { PaymentDto } from '../../payments/data/payment.model';

export type OrderDetailLoadState = 'idle' | 'loading' | 'invalid-id' | 'loaded' | 'error';

export type OrderCancellationState =
  | 'idle'
  | 'confirming'
  | 'validating'
  | 'cancelling'
  | 'cancellation-unconfirmed'
  | 'cancelled-release-pending'
  | 'cancelled-released'
  | 'cancelled-inventory-failed'
  | 'blocked'
  | 'unavailable'
  | 'reconciliation-required';

export interface CancellationUnresolvedMarker {
  readonly version: 1;
  readonly customerId: number;
  readonly orderId: number;
  readonly orderNumber: string;
  readonly recordedAt: number;
  readonly expiresAt: number;
}

export interface OrderCancellationEligibility {
  readonly eligible: boolean;
  readonly blockingReason: string | null;
  readonly requiresLookupRefresh: boolean;
}

export interface OrderCancellationResult {
  readonly state: OrderCancellationState;
  readonly message: string | null;
  readonly order: OrderDto | null;
}

export type OrderLifecycleStepStatus =
  | 'completed'
  | 'current'
  | 'upcoming'
  | 'cancelled'
  | 'failed'
  | 'unverified';

export interface OrderLifecycleStep {
  readonly id: string;
  readonly label: string;
  readonly status: OrderLifecycleStepStatus;
  readonly timestamp: string | null;
  readonly note: string | null;
}

export interface OrderLifecycleTerminalBranch {
  readonly kind: 'cancelled' | 'failed' | 'unrecognized';
  readonly title: string;
  readonly detail: string;
}

export interface OrderLifecycleEvaluation {
  readonly supported: boolean;
  readonly isTerminal: boolean;
  readonly currentLabel: string;
  readonly paymentDistinctNote: string | null;
  readonly steps: readonly OrderLifecycleStep[];
  readonly terminalBranch: OrderLifecycleTerminalBranch | null;
  readonly trackingDisclosure: string;
}

export type OrderDetailPaymentKind =
  | 'settled'
  | 'sync-pending'
  | 'unpaid'
  | 'in-progress'
  | 'unknown'
  | 'failed'
  | 'cancelled-unpaid'
  | 'refund-related'
  | 'reconciliation-required'
  | 'unavailable';

export interface OrderDetailPaymentPresentation {
  readonly kind: OrderDetailPaymentKind;
  readonly headline: string;
  readonly detail: string;
  readonly badgeLabel: string;
  readonly badgeVariant: 'success' | 'warning' | 'error' | 'info' | 'neutral';
  readonly currency: string;
  readonly itemsSubtotal: number;
  readonly shippingAmount: number;
  readonly taxAmount: number;
  readonly orderTotal: number;
  readonly recordedPayment: PaymentDto | null;
  readonly methodLabel: string | null;
  readonly attemptedAmountLabel: string | null;
  readonly attemptedAmount: number | null;
  readonly settledAmount: number | null;
  readonly settledAmountText: string;
  readonly refundedAmount: number;
  readonly refundableBalance: number | null;
  readonly hasRefundActivity: boolean;
  readonly transactionTimestamp: string | null;
  readonly transactionTimestampLabel: string;
  readonly canContinuePayment: boolean;
  readonly paymentContinuationRoute: readonly (string | number)[] | null;
  readonly canCheckPaymentStatus: boolean;
  readonly paymentStatusRoute: readonly (string | number)[] | null;
  readonly canViewReceipt: boolean;
  readonly receiptRoute: readonly (string | number)[] | null;
  readonly actionNotice: string | null;
}

export interface OrderDetailSummaryBadges {
  readonly orderStatus: OrderStatus;
  readonly paymentStatus: OrderPaymentStatus;
  readonly inventoryStatus: OrderInventoryStatus;
}
