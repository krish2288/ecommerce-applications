import { ProcessPaymentRequestDto, SupportedPaymentMethod } from './payment.model';

export type PaymentSubmissionState =
  | 'idle'
  | 'validating'
  | 'submitting'
  | 'outcome-unconfirmed'
  | 'existing-in-progress'
  | 'payment-completed'
  | 'synchronization-pending'
  | 'definitive-failure'
  | 'outcome-unknown'
  | 'reconciliation-required'
  | 'session-ended'
  | 'blocked';

export type PaymentAttemptPersistenceState =
  | 'submitting'
  | 'outcome-unconfirmed'
  | 'sync-pending'
  | 'existing-in-progress'
  | 'conflict';

export interface FrozenPaymentAttempt {
  readonly version: 1;
  readonly customerId: number;
  readonly orderId: number;
  readonly orderNumber: string;
  readonly method: SupportedPaymentMethod;
  readonly request: ProcessPaymentRequestDto;
  readonly idempotencyKey: string;
  readonly attemptState: PaymentAttemptPersistenceState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number;
  readonly lastErrorCode: string | null;
  readonly lastStatusMessage: string | null;
}

export interface PaymentUnresolvedMarker {
  readonly version: 1;
  readonly customerId: number;
  readonly orderId: number;
  readonly recordedAt: number;
}
