import { catchError, map, Observable, of } from 'rxjs';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  DEFAULT_CURRENCY_CODE_VALUE,
  formatCurrencyAmount,
  hasUniqueIdAndReference,
  parseExactBackendCents,
  SUPPORTED_LEDGER_CURRENCIES,
} from '../../../core/utils/monetary.utils';
import { toCentsHalfUp } from '../../checkout/data/checkout-pricing.utils';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import {
  ALL_BACKEND_PAYMENT_METHODS,
  isAbandonedPreClaimPayment,
  isKnownEventDispatchStatus,
  isKnownPaymentRecordStatus,
  PaymentDto,
  PaymentRecordStatus,
  PaymentRefundDto,
  PaymentTransactionDto,
  SUPPORTED_REFUND_STATUSES,
  SUPPORTED_TRANSACTION_STATUSES,
  SUPPORTED_TRANSACTION_TYPES,
} from './payment.model';
import {
  PaymentAttentionNotice,
  PaymentDetailRefundSyncState,
  PaymentHistoryBadge,
  PaymentHistoryCardViewModel,
  PaymentHistorySecondaryAction,
  PaymentMonetarySummary,
} from './payment-history.model';
import {
  describeEventDispatchStatus,
  describePaymentMethodLabel,
} from './payment-status.utils';

const SETTLED_OR_REFUND_PAYMENT_STATUSES: ReadonlySet<PaymentRecordStatus> = new Set([
  'COMPLETED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'REFUND_FAILED',
]);

const REFUND_ACTIVE_PAYMENT_STATUSES: ReadonlySet<PaymentRecordStatus> = new Set([
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'REFUND_FAILED',
]);

const IN_PROGRESS_OR_UNCONFIRMED_PAYMENT_STATUSES: ReadonlySet<PaymentRecordStatus> = new Set([
  'INITIATED',
  'PENDING',
  'PROCESSING',
  'UNKNOWN',
]);

const SUPPORTED_METHOD_SET: ReadonlySet<string> = new Set(ALL_BACKEND_PAYMENT_METHODS);
const SUPPORTED_TX_TYPE_SET: ReadonlySet<string> = new Set(SUPPORTED_TRANSACTION_TYPES);
const SUPPORTED_TX_STATUS_SET: ReadonlySet<string> = new Set(SUPPORTED_TRANSACTION_STATUSES);
const SUPPORTED_REFUND_STATUS_SET: ReadonlySet<string> = new Set(SUPPORTED_REFUND_STATUSES);

/**
 * Strictly parses positive safe integer route `id` parameters before dispatching any API call.
 */
export function parseStrictPaymentId(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * Converts a non-negative monetary amount to integer minor units (USD cents),
 * returning `0` for `0` and `null` for negative, non-finite, or unparseable values.
 */
export function toNonNegativeCentsHalfUp(rawValue: unknown): number | null {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue) || rawValue < 0) {
    return null;
  }
  if (rawValue === 0) {
    return 0;
  }
  return toCentsHalfUp(rawValue);
}

export interface TransactionValidationOptions {
  readonly normalizeEnums?: boolean;
}

export interface RefundRecordValidationContext {
  readonly expectedPaymentId?: number;
  readonly expectedOrderId?: number;
  readonly expectedCurrency?: string;
  readonly normalizeStatus?: boolean;
}

export function isValidTransactionRecord(
  tx: unknown,
  expectedCurrency: string,
  options?: TransactionValidationOptions,
): tx is PaymentTransactionDto {
  if (!tx || typeof tx !== 'object') {
    return false;
  }
  const candidate = tx as Partial<PaymentTransactionDto>;
  const amountCents = parseExactBackendCents(candidate.amount, { allowZero: false });
  const normalize = (value: string) =>
    options?.normalizeEnums ? value.trim().toUpperCase() : value;
  return (
    typeof candidate.id === 'number' &&
    Number.isSafeInteger(candidate.id) &&
    candidate.id >= 1 &&
    typeof candidate.transactionReference === 'string' &&
    candidate.transactionReference.trim().length > 0 &&
    typeof candidate.transactionType === 'string' &&
    SUPPORTED_TX_TYPE_SET.has(normalize(candidate.transactionType)) &&
    typeof candidate.attemptNumber === 'number' &&
    Number.isSafeInteger(candidate.attemptNumber) &&
    candidate.attemptNumber >= 1 &&
    amountCents !== null &&
    typeof candidate.currency === 'string' &&
    candidate.currency.trim().toUpperCase() === expectedCurrency &&
    typeof candidate.paymentMethod === 'string' &&
    SUPPORTED_METHOD_SET.has(normalize(candidate.paymentMethod)) &&
    typeof candidate.status === 'string' &&
    SUPPORTED_TX_STATUS_SET.has(normalize(candidate.status)) &&
    typeof candidate.simulated === 'boolean'
  );
}

export function isValidRefundRecordWithContext(
  refund: unknown,
  context?: RefundRecordValidationContext,
): refund is PaymentRefundDto {
  if (!refund || typeof refund !== 'object') {
    return false;
  }
  const candidate = refund as Partial<PaymentRefundDto>;
  const expectedCurrency = (context?.expectedCurrency ?? DEFAULT_CURRENCY_CODE_VALUE)
    .trim()
    .toUpperCase();
  const amountCents = parseExactBackendCents(candidate.amount, { allowZero: false });
  const status =
    typeof candidate.status === 'string'
      ? context?.normalizeStatus
        ? candidate.status.trim().toUpperCase()
        : candidate.status
      : '';

  if (
    typeof candidate.id !== 'number' ||
    !Number.isSafeInteger(candidate.id) ||
    candidate.id < 1 ||
    typeof candidate.refundReference !== 'string' ||
    candidate.refundReference.trim().length === 0 ||
    typeof candidate.paymentId !== 'number' ||
    !Number.isSafeInteger(candidate.paymentId) ||
    candidate.paymentId < 1 ||
    typeof candidate.orderId !== 'number' ||
    !Number.isSafeInteger(candidate.orderId) ||
    candidate.orderId < 1 ||
    amountCents === null ||
    typeof candidate.currency !== 'string' ||
    candidate.currency.trim().toUpperCase() !== expectedCurrency ||
    typeof candidate.status !== 'string' ||
    !SUPPORTED_REFUND_STATUS_SET.has(status) ||
    typeof candidate.reason !== 'string' ||
    candidate.reason.trim().length === 0 ||
    typeof candidate.simulated !== 'boolean'
  ) {
    return false;
  }
  if (context?.expectedPaymentId !== undefined && candidate.paymentId !== context.expectedPaymentId) {
    return false;
  }
  if (context?.expectedOrderId !== undefined && candidate.orderId !== context.expectedOrderId) {
    return false;
  }
  return true;
}

/**
 * Validates an individual `PaymentRefundDto` record against its parent payment/order identity,
 * currency, positive amount, non-empty reason, and verified backend refund status enum.
 */
export function isValidRefundRecord(
  refund: unknown,
  expectedPaymentId: number,
  expectedOrderId: number,
  expectedCurrency: string,
): refund is PaymentRefundDto {
  return isValidRefundRecordWithContext(refund, {
    expectedPaymentId,
    expectedOrderId,
    expectedCurrency,
  });
}

export function hasUniqueTransactions(
  transactions: readonly PaymentTransactionDto[],
  trimReference = false,
): boolean {
  return hasUniqueIdAndReference(transactions, (tx) => tx.transactionReference, trimReference);
}

export function hasUniqueRefunds(
  refunds: readonly PaymentRefundDto[],
  trimReference = false,
): boolean {
  return hasUniqueIdAndReference(refunds, (r) => r.refundReference, trimReference);
}

export function sumCompletedRefundCents(refunds: readonly PaymentRefundDto[]): number | null {
  let totalCents = 0;
  for (const rfnd of refunds) {
    if (rfnd.status === 'COMPLETED') {
      const c = parseExactBackendCents(rfnd.amount, { allowZero: false });
      if (c === null) {
        return null;
      }
      totalCents += c;
    }
  }
  return totalCents;
}

export function areRefundRecordsConsistentWithPayment(
  payment: PaymentDto,
  refunds: readonly PaymentRefundDto[],
): boolean {
  const refundedCents = parseExactBackendCents(payment.refundedAmount ?? 0, { allowZero: true });
  if (refundedCents === null) {
    return false;
  }
  if (!hasUniqueRefunds(refunds)) {
    return false;
  }
  if (refunds.length === 0) {
    return refundedCents === 0;
  }
  const completedCents = sumCompletedRefundCents(refunds);
  return completedCents !== null && completedCents === refundedCents;
}

/**
 * Reconciles embedded `payment.refunds` with independently fetched `/api/payments/{id}/refunds`
 * without presenting mismatched, truncated, or unverified refund totals as verified.
 */
export function reconcilePaymentRefunds(
  payment: PaymentDto,
  fetchedRefunds: readonly PaymentRefundDto[] | null,
  fetchFailed = false,
): PaymentDetailRefundSyncState {
  const embedded = Array.isArray(payment.refunds) ? payment.refunds : [];
  const refundedCents = parseExactBackendCents(payment.refundedAmount ?? 0, { allowZero: true }) ?? 0;

  const embeddedHasValidShapes =
    hasUniqueRefunds(embedded) &&
    embedded.every((r) =>
      isValidRefundRecord(r, payment.id, payment.orderId, payment.currency.trim().toUpperCase()),
    );
  const embeddedAggregateValid =
    embeddedHasValidShapes &&
    (embedded.length > 0
      ? sumCompletedRefundCents(embedded) === refundedCents
      : refundedCents === 0);

  if (fetchedRefunds === null) {
    if (!hasRefundSignal(payment) && !fetchFailed) {
      return {
        status: embeddedAggregateValid ? 'embedded' : 'contradictory',
        refunds: embeddedAggregateValid ? embedded : [],
        refundAmountsVerified: embeddedAggregateValid,
        notice: embeddedAggregateValid
          ? null
          : 'Embedded refund records contradict the payment refunded balance.',
      };
    }
    return {
      status: !embeddedAggregateValid && embedded.length > 0 ? 'contradictory' : 'unavailable',
      refunds: embeddedHasValidShapes ? embedded : [],
      refundAmountsVerified: false,
      notice:
        'Refund ledger verification is temporarily unavailable; displayed refund figures are unverified and adjusted receipt printing is disabled.',
    };
  }

  const currency = payment.currency.trim().toUpperCase();
  const fetchedValidShape =
    hasUniqueRefunds(fetchedRefunds) &&
    fetchedRefunds.every((r) => isValidRefundRecord(r, payment.id, payment.orderId, currency));

  if (!fetchedValidShape) {
    return {
      status: 'contradictory',
      refunds: embeddedHasValidShapes ? embedded : [],
      refundAmountsVerified: false,
      notice:
        'Dedicated refund endpoint returned malformed or duplicate refund records. Amounts cannot be verified.',
    };
  }

  const fetchedCompletedCents = sumCompletedRefundCents(fetchedRefunds);
  if (fetchedCompletedCents === null || fetchedCompletedCents !== refundedCents) {
    return {
      status: 'contradictory',
      refunds: fetchedRefunds,
      refundAmountsVerified: false,
      notice:
        'Completed refund totals returned by the refund ledger do not match the payment refunded amount. Adjusted receipt printing is disabled.',
    };
  }

  if (embedded.length > 0) {
    const embeddedSig = embedded
      .map((r) => `${r.id}:${r.refundReference}:${r.status}:${parseExactBackendCents(r.amount, { allowZero: false })}`)
      .sort()
      .join('|');
    const fetchedSig = fetchedRefunds
      .map((r) => `${r.id}:${r.refundReference}:${r.status}:${parseExactBackendCents(r.amount, { allowZero: false })}`)
      .sort()
      .join('|');
    if (embeddedSig !== fetchedSig) {
      return {
        status: 'contradictory',
        refunds: fetchedRefunds,
        refundAmountsVerified: false,
        notice:
          'Embedded payment refund records differ from the dedicated refund ledger response. Refresh status to reconcile.',
      };
    }
  }

  const amountCents = parseExactBackendCents(payment.amount, { allowZero: false }) ?? 0;
  if (
    (payment.status === 'PARTIALLY_REFUNDED' &&
      (refundedCents <= 0 || refundedCents >= amountCents)) ||
    (payment.status === 'REFUNDED' && refundedCents !== amountCents)
  ) {
    return {
      status: 'contradictory',
      refunds: fetchedRefunds,
      refundAmountsVerified: false,
      notice:
        'Payment refund status does not match the recorded refunded balance. Adjusted receipt printing is disabled.',
    };
  }

  if (refundedCents > 0 && fetchedRefunds.length === 0) {
    return {
      status: 'contradictory',
      refunds: [],
      refundAmountsVerified: false,
      notice:
        'Payment shows a non-zero refunded balance without individual refund records to corroborate it.',
    };
  }

  if (
    payment.status === 'REFUND_PENDING' ||
    payment.status === 'REFUND_FAILED' ||
    fetchedRefunds.some((r) => r.status === 'PENDING' || r.status === 'FAILED')
  ) {
    const hasPendingRow =
      payment.status === 'REFUND_PENDING' ||
      fetchedRefunds.some((r) => r.status === 'PENDING');
    return {
      status: 'verified',
      refunds: fetchedRefunds,
      refundAmountsVerified: false,
      notice: hasPendingRow
        ? 'A refund is currently pending completion; adjusted receipt printing waits until finalized.'
        : 'A refund attempt failed or remains unfinalized; adjusted receipt printing is disabled.',
    };
  }

  return {
    status: 'verified',
    refunds: fetchedRefunds,
    refundAmountsVerified: true,
    notice: null,
  };
}

export interface RefundSyncVerificationResult {
  readonly forbidden: boolean;
  readonly state: PaymentDetailRefundSyncState;
}

/**
 * Queries `GET /api/payments/{id}/refunds` whenever a payment or linked order carries refund
 * activity, reconciles embedded vs fetched records fail-closed, and maps `403` isolation.
 */
export function fetchPaymentRefundVerification(
  paymentApi: Partial<Pick<PaymentApiService, 'getPaymentRefunds'>>,
  payment: PaymentDto,
  linkedOrderPaymentStatus?: string | null,
): Observable<RefundSyncVerificationResult> {
  const needsRefundCheck =
    hasRefundSignal(payment) || linkedOrderPaymentStatus === 'REFUNDED';
  if (!needsRefundCheck) {
    return of({
      forbidden: false,
      state: reconcilePaymentRefunds(payment, null, false),
    });
  }

  if (typeof paymentApi.getPaymentRefunds !== 'function') {
    return of({
      forbidden: false,
      state: reconcilePaymentRefunds(payment, null, true),
    });
  }

  return paymentApi.getPaymentRefunds(payment.id).pipe(
    map((refunds): RefundSyncVerificationResult => ({
      forbidden: false,
      state: Array.isArray(refunds)
        ? reconcilePaymentRefunds(payment, refunds, false)
        : reconcilePaymentRefunds(payment, null, true),
    })),
    catchError((err: unknown) => {
      if (err instanceof ApiError && err.status === 403) {
        return of<RefundSyncVerificationResult>({
          forbidden: true,
          state: {
            status: 'unavailable',
            refunds: [],
            refundAmountsVerified: false,
            notice: 'You are not authorized to access refund records for this payment.',
          },
        });
      }
      return of<RefundSyncVerificationResult>({
        forbidden: false,
        state: reconcilePaymentRefunds(payment, null, true),
      });
    }),
  );
}

/**
 * Validates customer ownership, non-negative monetary invariants, supported currency (`INR` / legacy `USD`),
 * unique IDs/references, and nested transaction/refund record integrity before storing
 * or rendering any `PaymentDto`.
 */
export function isValidCustomerPaymentRecord(
  payment: unknown,
  expectedCustomerId: number,
): payment is PaymentDto {
  if (!payment || typeof payment !== 'object') {
    return false;
  }
  const p = payment as Partial<PaymentDto>;
  if (
    !Number.isSafeInteger(expectedCustomerId) ||
    expectedCustomerId < 1 ||
    typeof p.id !== 'number' ||
    !Number.isSafeInteger(p.id) ||
    p.id < 1 ||
    typeof p.orderId !== 'number' ||
    !Number.isSafeInteger(p.orderId) ||
    p.orderId < 1 ||
    typeof p.customerId !== 'number' ||
    !Number.isSafeInteger(p.customerId) ||
    p.customerId !== expectedCustomerId ||
    typeof p.paymentReference !== 'string' ||
    p.paymentReference.trim().length === 0 ||
    typeof p.paymentMethod !== 'string' ||
    !SUPPORTED_METHOD_SET.has(p.paymentMethod) ||
    typeof p.status !== 'string' ||
    p.status.trim().length === 0
  ) {
    return false;
  }

  const currency = typeof p.currency === 'string' ? p.currency.trim().toUpperCase() : '';
  if (!SUPPORTED_LEDGER_CURRENCIES.has(currency)) {
    return false;
  }

  const amountCents = parseExactBackendCents(p.amount, { allowZero: false });
  const refundedCents = parseExactBackendCents(p.refundedAmount ?? 0, { allowZero: true });
  const balanceCents =
    p.refundableBalance === undefined || p.refundableBalance === null
      ? amountCents !== null && refundedCents !== null
        ? amountCents - refundedCents
        : null
      : parseExactBackendCents(p.refundableBalance, { allowZero: true });

  if (
    amountCents === null ||
    refundedCents === null ||
    balanceCents === null ||
    refundedCents > amountCents ||
    refundedCents + balanceCents !== amountCents
  ) {
    return false;
  }

  if (p.transactions !== undefined && p.transactions !== null) {
    if (!Array.isArray(p.transactions)) {
      return false;
    }
    for (const tx of p.transactions) {
      if (!isValidTransactionRecord(tx, currency)) {
        return false;
      }
    }
    if (!hasUniqueTransactions(p.transactions)) {
      return false;
    }
  }

  if (p.refunds !== undefined && p.refunds !== null) {
    if (!Array.isArray(p.refunds)) {
      return false;
    }
    for (const rfnd of p.refunds) {
      if (!isValidRefundRecord(rfnd, p.id, p.orderId, currency)) {
        return false;
      }
    }
    if (!hasUniqueRefunds(p.refunds)) {
      return false;
    }
    if (p.refunds.length > 0) {
      const completedRefundCents = sumCompletedRefundCents(p.refunds);
      if (completedRefundCents === null || completedRefundCents !== refundedCents) {
        return false;
      }
    }
  }

  return true;
}

export function hasRefundSignal(payment: PaymentDto): boolean {
  return (
    REFUND_ACTIVE_PAYMENT_STATUSES.has(payment.status) ||
    (payment.refundedAmount ?? 0) > 0 ||
    (payment.refunds?.length ?? 0) > 0
  );
}

/**
 * Classifies all 10 verified Payment Service statuses (plus unrecognized fallback).
 * When called without `linkedOrder` (e.g. list cards), relies exclusively on `PaymentDto` fields.
 */
export function describePaymentLedgerStatus(
  payment: PaymentDto,
  linkedOrder?: OrderDto | null,
): PaymentHistoryBadge {
  if (!isKnownPaymentRecordStatus(payment.status)) {
    return { label: 'Status unrecognized', variant: 'neutral' };
  }

  if (payment.status === 'INITIATED' && isAbandonedPreClaimPayment(payment, linkedOrder ?? undefined)) {
    return { label: 'Attempted — closed', variant: 'neutral' };
  }

  switch (payment.status) {
    case 'COMPLETED':
      return { label: 'Settled', variant: 'success' };
    case 'INITIATED':
      return { label: 'Attempted', variant: 'warning' };
    case 'PENDING':
      return { label: 'Pending', variant: 'warning' };
    case 'PROCESSING':
      return { label: 'Processing', variant: 'info' };
    case 'FAILED':
      return { label: 'Failed — not settled', variant: 'error' };
    case 'UNKNOWN':
      return { label: 'Outcome unconfirmed', variant: 'warning' };
    case 'REFUND_PENDING':
      return { label: 'Refund pending', variant: 'warning' };
    case 'PARTIALLY_REFUNDED':
      return { label: 'Partially refunded', variant: 'info' };
    case 'REFUNDED':
      return { label: 'Fully refunded', variant: 'neutral' };
    case 'REFUND_FAILED':
      return { label: 'Refund failed', variant: 'error' };
    default:
      return { label: 'Status unrecognized', variant: 'neutral' };
  }
}

/**
 * Strictly reports Payment Service's outbound event dispatch state (`eventDispatchStatus`)
 * without inferring downstream Order Service synchronization unless verified against `OrderDTO`.
 */
export function describePaymentSyncStatus(payment: PaymentDto): PaymentHistoryBadge | null {
  if (!SETTLED_OR_REFUND_PAYMENT_STATUSES.has(payment.status)) {
    return null;
  }
  const dispatch = payment.eventDispatchStatus;
  if (!dispatch) {
    return null;
  }
  if (!isKnownEventDispatchStatus(dispatch)) {
    return { label: 'Dispatch status unrecognized', variant: 'neutral' };
  }
  switch (dispatch) {
    case 'SENT':
      return { label: 'Event dispatched', variant: 'neutral' };
    case 'PENDING':
      return { label: 'Event dispatch pending', variant: 'warning' };
    case 'FAILED':
      return { label: 'Event dispatch delayed', variant: 'warning' };
    case 'NOT_REQUIRED':
      return null;
  }
}

/**
 * Distinguishes coarse `OrderService` `Order.PaymentStatus` (`PENDING` | `COMPLETED` | `FAILED` | `REFUNDED`)
 * from `PaymentService`'s authoritative partial vs full refund status.
 */
export function describeLinkedOrderPayment(
  order: OrderDto,
  payment: PaymentDto,
): { readonly badge: PaymentHistoryBadge; readonly coarseRefundNote: string | null } {
  switch (order.paymentStatus) {
    case 'REFUNDED':
      if (payment.status === 'PARTIALLY_REFUNDED') {
        return {
          badge: { label: 'Order flag: Refunded (partial)', variant: 'info' },
          coarseRefundNote:
            'Order Service records a coarse Refunded flag for any refund activity; Payment Service holds the authoritative partial refund balance.',
        };
      }
      if (payment.status === 'REFUNDED') {
        return {
          badge: { label: 'Order flag: Refunded (full)', variant: 'neutral' },
          coarseRefundNote: null,
        };
      }
      return {
        badge: { label: 'Order flag: Refunded', variant: 'warning' },
        coarseRefundNote:
          'Order Service reports Refunded status while Payment Service reflects an in-progress or differing refund state.',
      };
    case 'COMPLETED':
      return {
        badge: { label: 'Order flag: Paid', variant: 'success' },
        coarseRefundNote: null,
      };
    case 'FAILED':
      return {
        badge: { label: 'Order flag: Failed', variant: 'error' },
        coarseRefundNote: null,
      };
    case 'PENDING':
      return {
        badge: { label: 'Order flag: Pending', variant: 'warning' },
        coarseRefundNote: null,
      };
    default:
      return {
        badge: { label: 'Order payment unrecognized', variant: 'neutral' },
        coarseRefundNote: null,
      };
  }
}

/**
 * Computes honest monetary attribution distinguishing original/attempted amounts,
 * settled amounts, refunded totals, and remaining refundable balances.
 */
export function buildPaymentMonetarySummary(payment: PaymentDto): PaymentMonetarySummary {
  const currency = payment.currency?.trim().toUpperCase() || DEFAULT_CURRENCY_CODE_VALUE;
  const amountCents = parseExactBackendCents(payment.amount, { allowZero: false });
  const refundedCents = parseExactBackendCents(payment.refundedAmount ?? 0, { allowZero: true });
  const balanceCents =
    payment.refundableBalance === undefined || payment.refundableBalance === null
      ? amountCents !== null && refundedCents !== null
        ? amountCents - refundedCents
        : null
      : parseExactBackendCents(payment.refundableBalance, { allowZero: true });

  const isMonetaryConsistent =
    SUPPORTED_LEDGER_CURRENCIES.has(currency) &&
    amountCents !== null &&
    refundedCents !== null &&
    balanceCents !== null &&
    refundedCents <= amountCents &&
    refundedCents + balanceCents === amountCents;

  const originalAmount = amountCents !== null ? amountCents / 100 : payment.amount;
  const refundedAmount = refundedCents !== null ? refundedCents / 100 : 0;
  const refundableBalance = balanceCents !== null ? balanceCents / 100 : 0;
  const refundActivity = hasRefundSignal(payment);

  if (payment.status === 'FAILED') {
    return {
      originalAmount,
      amountLabel: 'Attempted Payment Amount',
      settledAmount: 0,
      settledAmountText: `${formatCurrencyAmount(0, currency)} (Not settled)`,
      refundedAmount,
      refundableBalance,
      currency,
      hasRefundActivity: refundActivity,
      isMonetaryConsistent,
    };
  }

  if (IN_PROGRESS_OR_UNCONFIRMED_PAYMENT_STATUSES.has(payment.status)) {
    return {
      originalAmount,
      amountLabel: 'Attempted Payment Amount',
      settledAmount: null,
      settledAmountText:
        payment.status === 'UNKNOWN' ? 'Outcome unconfirmed' : 'Not yet settled',
      refundedAmount,
      refundableBalance,
      currency,
      hasRefundActivity: refundActivity,
      isMonetaryConsistent,
    };
  }

  if (SETTLED_OR_REFUND_PAYMENT_STATUSES.has(payment.status)) {
    return {
      originalAmount,
      amountLabel: refundActivity ? 'Original Payment Amount' : 'Settled Amount',
      settledAmount: originalAmount,
      settledAmountText:
        payment.status === 'REFUNDED'
          ? 'Settled (fully refunded)'
          : payment.status === 'PARTIALLY_REFUNDED'
            ? 'Settled (partially refunded)'
            : 'Settled',
      refundedAmount,
      refundableBalance,
      currency,
      hasRefundActivity: refundActivity,
      isMonetaryConsistent,
    };
  }

  return {
    originalAmount,
    amountLabel: 'Recorded Amount',
    settledAmount: null,
    settledAmountText: 'Status unrecognized',
    refundedAmount,
    refundableBalance,
    currency,
    hasRefundActivity: refundActivity,
    isMonetaryConsistent,
  };
}

export function resolvePaymentTimestampInfo(payment: PaymentDto): {
  readonly timestamp: string | null;
  readonly label: string;
} {
  if (payment.transactionDate) {
    return { timestamp: payment.transactionDate, label: 'Transaction date' };
  }
  if (payment.createdAt) {
    return { timestamp: payment.createdAt, label: 'Record created' };
  }
  return { timestamp: null, label: 'Transaction date' };
}

export function resolvePaymentAttentionNotice(
  payment: PaymentDto,
  linkedOrder?: OrderDto | null,
): PaymentAttentionNotice | null {
  if (!isKnownPaymentRecordStatus(payment.status)) {
    return {
      variant: 'warning',
      message: 'Payment Service returned an unrecognized status. Open details to verify.',
    };
  }
  if (payment.status === 'UNKNOWN') {
    return {
      variant: 'warning',
      message:
        'Payment outcome could not be confirmed automatically. Check payment status before starting another payment.',
    };
  }
  if (
    payment.status === 'COMPLETED' &&
    (payment.eventDispatchStatus === 'PENDING' || payment.eventDispatchStatus === 'FAILED')
  ) {
    return {
      variant: 'warning',
      message: `Payment succeeded, and event dispatch reports: ${describeEventDispatchStatus(payment.eventDispatchStatus)}.`,
    };
  }
  if (payment.status === 'REFUND_FAILED') {
    return {
      variant: 'error',
      message:
        payment.failureReason ??
        'A refund attempt on this payment failed. Remaining refundable balance is unchanged.',
    };
  }
  if (payment.status === 'REFUND_PENDING') {
    return {
      variant: 'info',
      message: 'A refund is currently pending completion.',
    };
  }
  if (payment.status === 'FAILED') {
    return {
      variant: 'error',
      message: payment.failureReason ?? 'This simulated payment attempt did not settle.',
    };
  }
  if (
    payment.status === 'INITIATED' &&
    isAbandonedPreClaimPayment(payment, linkedOrder ?? undefined)
  ) {
    return {
      variant: 'info',
      message:
        payment.failureReason ?? 'Previous checkout attempt closed before charge settlement.',
    };
  }
  return null;
}

/**
 * Provides navigation links from `/account/payments` history cards without issuing N+1
 * order queries; `/orders/:orderId/confirmation` enforces authoritative receipt eligibility.
 */
export function resolvePaymentHistorySecondaryAction(
  payment: PaymentDto,
  expectedCustomerId: number | null,
): PaymentHistorySecondaryAction | null {
  if (
    expectedCustomerId === null ||
    !isValidCustomerPaymentRecord(payment, expectedCustomerId) ||
    !isKnownPaymentRecordStatus(payment.status)
  ) {
    return null;
  }

  if (SETTLED_OR_REFUND_PAYMENT_STATUSES.has(payment.status)) {
    return {
      kind: 'view-receipt',
      label: 'Order Confirmation',
      route: ['/orders', payment.orderId, 'confirmation'],
    };
  }

  if (
    IN_PROGRESS_OR_UNCONFIRMED_PAYMENT_STATUSES.has(payment.status) &&
    !isAbandonedPreClaimPayment(payment)
  ) {
    return {
      kind: 'check-status',
      label: 'Check Payment Status',
      route: ['/checkout/payment', payment.orderId],
    };
  }

  return null;
}

export function mapPaymentToHistoryCard(
  payment: PaymentDto,
  expectedCustomerId: number | null,
): PaymentHistoryCardViewModel {
  const ts = resolvePaymentTimestampInfo(payment);
  return {
    payment,
    statusBadge: describePaymentLedgerStatus(payment),
    syncBadge: describePaymentSyncStatus(payment),
    methodLabel: describePaymentMethodLabel(payment.paymentMethod),
    monetary: buildPaymentMonetarySummary(payment),
    transactionTimestamp: ts.timestamp,
    transactionTimestampLabel: ts.label,
    attemptCount: Array.isArray(payment.transactions) ? payment.transactions.length : 0,
    refundCount: Array.isArray(payment.refunds) ? payment.refunds.length : 0,
    attentionNotice: resolvePaymentAttentionNotice(payment),
    secondaryAction: resolvePaymentHistorySecondaryAction(payment, expectedCustomerId),
  };
}

export function describeTransactionStatus(status: string): PaymentHistoryBadge {
  switch (status.trim().toUpperCase()) {
    case 'SUCCEEDED':
      return { label: 'Succeeded', variant: 'success' };
    case 'INITIATED':
      return { label: 'Initiated', variant: 'warning' };
    case 'PROCESSING':
      return { label: 'Processing', variant: 'info' };
    case 'FAILED':
      return { label: 'Failed', variant: 'error' };
    case 'UNKNOWN':
      return { label: 'Outcome unconfirmed', variant: 'warning' };
    default:
      return { label: status || 'Unrecognized', variant: 'neutral' };
  }
}

export function describeRefundStatus(status: string): PaymentHistoryBadge {
  switch (status.trim().toUpperCase()) {
    case 'COMPLETED':
      return { label: 'Completed', variant: 'success' };
    case 'PENDING':
      return { label: 'Pending', variant: 'warning' };
    case 'FAILED':
      return { label: 'Failed', variant: 'error' };
    default:
      return { label: status || 'Unrecognized', variant: 'neutral' };
  }
}
