import { Params } from '@angular/router';
import { PageResponse } from '../../../core/api/page-response.model';
import {
  isKnownOrderInventoryStatus,
  isKnownOrderPaymentClaimStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderReconciliationStatus,
  isKnownOrderStatus,
  OrderDto,
} from '../../orders/data/order.model';
import {
  buildPaymentMonetarySummary,
  describeLinkedOrderPayment,
  hasRefundSignal,
  hasUniqueTransactions,
  parseStrictPaymentId,
} from '../../payments/data/payment-ledger.utils';
import {
  PaymentDetailRefundSyncState,
  PaymentMonetarySummary,
} from '../../payments/data/payment-history.model';
import {
  ALL_BACKEND_PAYMENT_METHODS,
  isKnownEventDispatchStatus,
  isKnownPaymentRecordStatus,
  KnownPaymentRecordStatus,
  PAYMENT_RECORD_STATUS_VALUES,
  PaymentDto,
  PaymentRefundDto,
  PaymentStatsDto,
  PaymentTransactionDto,
  SUPPORTED_REFUND_STATUSES,
  SUPPORTED_TRANSACTION_STATUSES,
  SUPPORTED_TRANSACTION_TYPES,
} from '../../payments/data/payment.model';
import {
  ADMIN_PAYMENT_PAGE_SIZE_OPTIONS,
  AdminPaymentAttentionItem,
  AdminPaymentLookupMode,
  AdminPaymentMonetaryView,
  AdminPaymentOrderVerification,
  AdminPaymentPageSize,
  AdminPaymentQuery,
  AdminPaymentStatsSummary,
  AdminRefundEligibility,
  AdminRefundTotalsBreakdown,
  AdminTransactionLedgerVerification,
  DEFAULT_ADMIN_PAYMENT_PAGE_SIZE,
  ParsedAdminPaymentQuery,
} from './admin-payment.model';

const SUPPORTED_METHODS: ReadonlySet<string> = new Set(ALL_BACKEND_PAYMENT_METHODS);
const SUPPORTED_TX_TYPES: ReadonlySet<string> = new Set(SUPPORTED_TRANSACTION_TYPES);
const SUPPORTED_TX_STATUSES: ReadonlySet<string> = new Set(SUPPORTED_TRANSACTION_STATUSES);
const SUPPORTED_REFUND_STATUSES_SET: ReadonlySet<string> = new Set(SUPPORTED_REFUND_STATUSES);
const STRICT_DECIMAL_2_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
const MAX_SAFE_WHOLE_DOLLARS = 90_071_992_547_409;
const UNSETTLED_PAYMENT_STATUSES = new Set<string>([
  'INITIATED',
  'PENDING',
  'PROCESSING',
  'FAILED',
  'UNKNOWN',
]);
const ALLOWED_QUERY_MODES = new Set<AdminPaymentLookupMode>([
  'all',
  'status',
  'payment-id',
  'order-id',
  'customer-id',
]);
const ALLOWED_PARAM_KEYS = new Set(['mode', 'status', 'q', 'page', 'size']);
const PAGE_SIZE_SET = new Set<number>(ADMIN_PAYMENT_PAGE_SIZE_OPTIONS);

function parseStrictNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return null;
  }
  const trimmed = String(raw).trim();
  if (!/^(?:0|[1-9]\d*)$/.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

export function createDefaultAdminPaymentQuery(): AdminPaymentQuery {
  return {
    mode: 'all',
    status: null,
    q: '',
    page: 0,
    size: DEFAULT_ADMIN_PAYMENT_PAGE_SIZE,
  };
}

export function parseAdminPaymentStatus(
  raw: unknown,
): KnownPaymentRecordStatus | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  return isKnownPaymentRecordStatus(normalized) ? normalized : null;
}

export function parseAdminPaymentQueryParams(params: Params): ParsedAdminPaymentQuery {
  let needsNormalization = false;
  for (const key of Object.keys(params)) {
    if (!ALLOWED_PARAM_KEYS.has(key)) {
      needsNormalization = true;
      break;
    }
  }

  const rawMode = typeof params['mode'] === 'string' ? params['mode'].trim().toLowerCase() : '';
  let mode: AdminPaymentLookupMode =
    rawMode && ALLOWED_QUERY_MODES.has(rawMode as AdminPaymentLookupMode)
      ? (rawMode as AdminPaymentLookupMode)
      : 'all';
  if (rawMode && mode !== rawMode) {
    needsNormalization = true;
  }

  const rawStatus = typeof params['status'] === 'string' ? params['status'].trim() : '';
  let status = rawStatus ? parseAdminPaymentStatus(rawStatus) : null;
  if (rawStatus && status === null) {
    needsNormalization = true;
  }

  // Normalize bare `?status=COMPLETED` to `mode='status'`, and reject missing status when `mode='status'`.
  if (status !== null && (mode === 'all' || !rawMode)) {
    mode = 'status';
    if (!rawMode) {
      needsNormalization = true;
    }
  } else if (mode === 'status' && status === null) {
    mode = 'all';
    needsNormalization = true;
  } else if (mode !== 'status' && status !== null) {
    status = null;
    needsNormalization = true;
  }

  const rawQ = typeof params['q'] === 'string' ? params['q'].trim() : '';
  let q = '';
  if (mode === 'payment-id' || mode === 'order-id' || mode === 'customer-id') {
    const parsedId = parseStrictPaymentId(rawQ);
    if (parsedId !== null) {
      q = String(parsedId);
      if (q !== params['q']) {
        needsNormalization = true;
      }
    } else {
      mode = 'all';
      needsNormalization = true;
    }
  } else if (rawQ.length > 0 || params['q'] !== undefined) {
    needsNormalization = true;
  }

  const rawPage = params['page'];
  const parsedPage = rawPage === undefined ? 0 : parseStrictNonNegativeInt(rawPage);
  const page = parsedPage ?? 0;
  if (rawPage !== undefined && parsedPage === null) {
    needsNormalization = true;
  }

  const rawSize = params['size'];
  const parsedSize = rawSize === undefined ? DEFAULT_ADMIN_PAYMENT_PAGE_SIZE : parseStrictNonNegativeInt(rawSize);
  const size: AdminPaymentPageSize =
    parsedSize !== null && PAGE_SIZE_SET.has(parsedSize)
      ? (parsedSize as AdminPaymentPageSize)
      : DEFAULT_ADMIN_PAYMENT_PAGE_SIZE;
  if (rawSize !== undefined && (parsedSize === null || !PAGE_SIZE_SET.has(parsedSize))) {
    needsNormalization = true;
  }

  return {
    query: { mode, status, q, page, size },
    needsNormalization,
  };
}

export function serializeAdminPaymentQueryParams(query: AdminPaymentQuery): Params {
  const result: Record<string, string | number> = {};
  if (query.mode === 'status' && query.status !== null) {
    result['mode'] = 'status';
    result['status'] = query.status;
  } else if (
    (query.mode === 'payment-id' || query.mode === 'order-id' || query.mode === 'customer-id') &&
    query.q.trim().length > 0
  ) {
    result['mode'] = query.mode;
    result['q'] = query.q.trim();
  }
  if (query.page > 0) {
    result['page'] = query.page;
  }
  if (query.size !== DEFAULT_ADMIN_PAYMENT_PAGE_SIZE) {
    result['size'] = query.size;
  }
  return result;
}

function parseDecimal2ToCents(
  repr: string,
  allowZero: boolean,
  maxWholeDollars = MAX_SAFE_WHOLE_DOLLARS,
): number | null {
  if (!STRICT_DECIMAL_2_PATTERN.test(repr)) {
    return null;
  }
  const [wholePart, fracPart = ''] = repr.split('.');
  const whole = Number(wholePart);
  if (!Number.isSafeInteger(whole) || whole > maxWholeDollars) {
    return null;
  }
  const cents = whole * 100 + Number(`${fracPart}00`.slice(0, 2));
  if (!Number.isSafeInteger(cents)) {
    return null;
  }
  if (!allowZero && cents <= 0) {
    return null;
  }
  return cents;
}

/**
 * Parses a backend financial number into exact integer USD cents without silent rounding.
 * Rejects non-finite values, negatives, strings, scientific notation, >2 decimals, and overflow.
 */
export function parseExactBackendCents(
  raw: unknown,
  options: { readonly allowZero?: boolean } = {},
): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return null;
  }
  const allowZero = options.allowZero ?? false;
  if (raw === 0) {
    return allowZero ? 0 : null;
  }
  return parseDecimal2ToCents(raw.toString().trim(), allowZero);
}

/**
 * Parses administrator-entered refund amount strings into exact USD cents without float rounding.
 */
export function parseExactRefundAmountInputCents(
  raw: string,
): { readonly ok: true; readonly cents: number; readonly amount: number } | { readonly ok: false; readonly message: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: 'Enter a refund amount in USD.' };
  }
  if (!STRICT_DECIMAL_2_PATTERN.test(trimmed)) {
    return {
      ok: false,
      message: 'Enter a valid positive amount with up to 2 decimal places (e.g. 25.00).',
    };
  }
  const cents = parseDecimal2ToCents(trimmed, false, 99_999_999);
  if (cents === null || cents > 9_999_999_999) {
    return {
      ok: false,
      message: 'Refund amount must be between $0.01 and $99,999,999.99.',
    };
  }
  return {
    ok: true,
    cents,
    amount: Number((cents / 100).toFixed(2)),
  };
}

export function validateRefundReasonInput(
  raw: string,
): { readonly ok: true; readonly trimmed: string } | { readonly ok: false; readonly message: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: 'Enter a clear refund reason for the audit record.' };
  }
  if (trimmed.length > 500) {
    return { ok: false, message: 'Refund reason must not exceed 500 characters.' };
  }
  return { ok: true, trimmed };
}

export function createRefundIdempotencyKey(paymentId: number): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `admin-refund-${paymentId}-${Date.now()}-${rand}`;
}

export function safeAddCents(a: number, b: number): number | null {
  if (
    !Number.isSafeInteger(a) ||
    !Number.isSafeInteger(b) ||
    a < 0 ||
    b < 0 ||
    a > Number.MAX_SAFE_INTEGER - b
  ) {
    return null;
  }
  return a + b;
}

function formatCentsUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function isValidAdminTransactionRecord(
  tx: unknown,
  expectedCurrency = 'USD',
): tx is PaymentTransactionDto {
  if (!tx || typeof tx !== 'object') {
    return false;
  }
  const candidate = tx as Partial<PaymentTransactionDto>;
  const amountCents = parseExactBackendCents(candidate.amount, { allowZero: false });
  return (
    typeof candidate.id === 'number' &&
    Number.isSafeInteger(candidate.id) &&
    candidate.id >= 1 &&
    typeof candidate.transactionReference === 'string' &&
    candidate.transactionReference.trim().length > 0 &&
    typeof candidate.transactionType === 'string' &&
    SUPPORTED_TX_TYPES.has(candidate.transactionType.trim().toUpperCase()) &&
    typeof candidate.attemptNumber === 'number' &&
    Number.isSafeInteger(candidate.attemptNumber) &&
    candidate.attemptNumber >= 1 &&
    amountCents !== null &&
    typeof candidate.currency === 'string' &&
    candidate.currency.trim().toUpperCase() === expectedCurrency &&
    typeof candidate.paymentMethod === 'string' &&
    SUPPORTED_METHODS.has(candidate.paymentMethod.trim().toUpperCase()) &&
    typeof candidate.status === 'string' &&
    SUPPORTED_TX_STATUSES.has(candidate.status.trim().toUpperCase()) &&
    typeof candidate.simulated === 'boolean'
  );
}

export function verifyAdminTransactionLedger(
  payment: PaymentDto,
): AdminTransactionLedgerVerification {
  const list = Array.isArray(payment.transactions) ? payment.transactions : [];
  if (list.length === 0) {
    return { status: 'empty', count: 0, message: null };
  }
  const currency = typeof payment.currency === 'string' ? payment.currency.trim().toUpperCase() : '';
  if (currency !== 'USD') {
    return {
      status: 'invalid',
      count: list.length,
      message: 'Transaction ledger currency cannot be verified because payment currency is unsupported.',
    };
  }
  const seenIds = new Set<number>();
  const seenRefs = new Set<string>();
  for (const tx of list) {
    if (!isValidAdminTransactionRecord(tx, currency)) {
      return {
        status: 'invalid',
        count: list.length,
        message: 'Transaction ledger contains malformed fields, unsupported currency, or invalid precision.',
      };
    }
    const normalizedRef = tx.transactionReference.trim();
    if (seenIds.has(tx.id) || seenRefs.has(normalizedRef)) {
      return {
        status: 'invalid',
        count: list.length,
        message: 'Transaction ledger contains duplicate transaction identifiers or references.',
      };
    }
    seenIds.add(tx.id);
    seenRefs.add(normalizedRef);
  }
  return { status: 'verified', count: list.length, message: null };
}

function isValidAdminRefundRecord(
  refund: unknown,
  context?: {
    readonly expectedPaymentId?: number;
    readonly expectedOrderId?: number;
    readonly expectedCurrency?: string;
  },
): refund is PaymentRefundDto {
  if (!refund || typeof refund !== 'object') {
    return false;
  }
  const r = refund as Partial<PaymentRefundDto>;
  const expectedCurrency = (context?.expectedCurrency ?? 'USD').trim().toUpperCase();
  const amountCents = parseExactBackendCents(r.amount, { allowZero: false });
  if (
    typeof r.id !== 'number' ||
    !Number.isSafeInteger(r.id) ||
    r.id < 1 ||
    typeof r.refundReference !== 'string' ||
    r.refundReference.trim().length === 0 ||
    typeof r.paymentId !== 'number' ||
    !Number.isSafeInteger(r.paymentId) ||
    r.paymentId < 1 ||
    typeof r.orderId !== 'number' ||
    !Number.isSafeInteger(r.orderId) ||
    r.orderId < 1 ||
    amountCents === null ||
    typeof r.currency !== 'string' ||
    r.currency.trim().toUpperCase() !== expectedCurrency ||
    typeof r.status !== 'string' ||
    !SUPPORTED_REFUND_STATUSES_SET.has(r.status.trim().toUpperCase()) ||
    typeof r.reason !== 'string' ||
    r.reason.trim().length === 0 ||
    typeof r.simulated !== 'boolean'
  ) {
    return false;
  }
  if (context?.expectedPaymentId !== undefined && r.paymentId !== context.expectedPaymentId) {
    return false;
  }
  if (context?.expectedOrderId !== undefined && r.orderId !== context.expectedOrderId) {
    return false;
  }
  return true;
}

/**
 * Validates structural shape, identifiers, currency (`USD`), strict 2-decimal precision,
 * safe integer bounds, and nested transaction entries without hiding contradictory refund
 * totals that detail reconciliation reports explicitly to administrators.
 */
export function isStructurallyValidAdminPayment(raw: unknown): raw is PaymentDto {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const p = raw as Partial<PaymentDto>;
  if (
    typeof p.id !== 'number' ||
    !Number.isSafeInteger(p.id) ||
    p.id < 1 ||
    typeof p.orderId !== 'number' ||
    !Number.isSafeInteger(p.orderId) ||
    p.orderId < 1 ||
    typeof p.customerId !== 'number' ||
    !Number.isSafeInteger(p.customerId) ||
    p.customerId < 1 ||
    typeof p.paymentReference !== 'string' ||
    p.paymentReference.trim().length === 0 ||
    typeof p.paymentMethod !== 'string' ||
    !SUPPORTED_METHODS.has(p.paymentMethod) ||
    typeof p.status !== 'string' ||
    p.status.trim().length === 0
  ) {
    return false;
  }

  const currency = typeof p.currency === 'string' ? p.currency.trim().toUpperCase() : '';
  if (currency !== 'USD') {
    return false;
  }

  const amountCents = parseExactBackendCents(p.amount, { allowZero: false });
  const refundedCents = parseExactBackendCents(p.refundedAmount ?? 0, { allowZero: true });
  if (amountCents === null || refundedCents === null) {
    return false;
  }
  if (p.refundableBalance !== undefined && p.refundableBalance !== null) {
    const balanceCents = parseExactBackendCents(p.refundableBalance, { allowZero: true });
    if (balanceCents === null || safeAddCents(refundedCents, balanceCents) === null) {
      return false;
    }
  }

  if (p.transactions !== undefined && p.transactions !== null) {
    if (!Array.isArray(p.transactions)) {
      return false;
    }
    for (const tx of p.transactions) {
      if (!isValidAdminTransactionRecord(tx, currency)) {
        return false;
      }
    }
    if (!hasUniqueTransactions(p.transactions)) {
      return false;
    }
  }

  if (p.refunds !== undefined && p.refunds !== null && !Array.isArray(p.refunds)) {
    return false;
  }

  return true;
}

export function validateAdminPaymentPage(
  raw: unknown,
): raw is PageResponse<PaymentDto> {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const page = raw as Partial<PageResponse<PaymentDto>>;
  if (
    !Array.isArray(page.content) ||
    typeof page.number !== 'number' ||
    !Number.isSafeInteger(page.number) ||
    page.number < 0 ||
    typeof page.size !== 'number' ||
    !Number.isSafeInteger(page.size) ||
    page.size < 1 ||
    typeof page.totalElements !== 'number' ||
    !Number.isSafeInteger(page.totalElements) ||
    page.totalElements < 0 ||
    typeof page.totalPages !== 'number' ||
    !Number.isSafeInteger(page.totalPages) ||
    page.totalPages < 0
  ) {
    return false;
  }

  const seenIds = new Set<number>();
  const seenRefs = new Set<string>();
  for (const item of page.content) {
    if (!isStructurallyValidAdminPayment(item)) {
      return false;
    }
    if (seenIds.has(item.id) || seenRefs.has(item.paymentReference)) {
      return false;
    }
    seenIds.add(item.id);
    seenRefs.add(item.paymentReference);
  }
  return true;
}

export function validateAdminPaymentStats(raw: unknown): AdminPaymentStatsSummary | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const s = raw as Partial<PaymentStatsDto>;
  const fields = [
    s.totalPayments,
    s.successfulPayments,
    s.failedPayments,
    s.pendingPayments,
    s.refundedPayments,
  ];
  if (fields.some((v) => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)) {
    return null;
  }

  const totalPayments = s.totalPayments!;
  const successfulPayments = s.successfulPayments!;
  const failedPayments = s.failedPayments!;
  const pendingPayments = s.pendingPayments!;
  const refundedPayments = s.refundedPayments!;

  const bucketSum =
    successfulPayments + failedPayments + pendingPayments + refundedPayments;
  const isBucketTotalConsistent = bucketSum <= totalPayments;

  return {
    totalPayments,
    successfulPayments,
    failedPayments,
    pendingPayments,
    refundedPayments,
    unbucketedPaymentsCount: isBucketTotalConsistent
      ? totalPayments - bucketSum
      : null,
    isBucketTotalConsistent,
  };
}

export function computeAdminRefundTotalsBreakdown(
  refunds: readonly PaymentRefundDto[],
  context?: {
    readonly expectedPaymentId?: number;
    readonly expectedOrderId?: number;
    readonly expectedCurrency?: string;
  },
): AdminRefundTotalsBreakdown {
  let completedCents = 0;
  let pendingCents = 0;
  let failedCents = 0;
  let completedCount = 0;
  let pendingCount = 0;
  let failedCount = 0;

  if (!Array.isArray(refunds)) {
    return {
      isValid: false,
      invalidReason: 'Refund ledger response was not an array.',
      completedCents: null,
      pendingCents: null,
      failedCents: null,
      completedCount: 0,
      pendingCount: 0,
      failedCount: 0,
    };
  }

  const seenIds = new Set<number>();
  const seenRefs = new Set<string>();

  for (const r of refunds) {
    if (!isValidAdminRefundRecord(r, context)) {
      return {
        isValid: false,
        invalidReason:
          'Refund ledger contains malformed amounts, unsupported precision, wrong parent identity, currency mismatch, or unrecognized status.',
        completedCents: null,
        pendingCents: null,
        failedCents: null,
        completedCount: 0,
        pendingCount: 0,
        failedCount: 0,
      };
    }

    const ref = r.refundReference.trim();
    if (seenIds.has(r.id) || seenRefs.has(ref)) {
      return {
        isValid: false,
        invalidReason: 'Refund ledger contains duplicate refund identifiers or references.',
        completedCents: null,
        pendingCents: null,
        failedCents: null,
        completedCount: 0,
        pendingCount: 0,
        failedCount: 0,
      };
    }
    seenIds.add(r.id);
    seenRefs.add(ref);

    const cents = parseExactBackendCents(r.amount, { allowZero: false });
    if (cents === null) {
      return {
        isValid: false,
        invalidReason: 'Refund amount failed exact monetary precision validation.',
        completedCents: null,
        pendingCents: null,
        failedCents: null,
        completedCount: 0,
        pendingCount: 0,
        failedCount: 0,
      };
    }

    const status = r.status.trim().toUpperCase();
    if (status === 'COMPLETED') {
      const next = safeAddCents(completedCents, cents);
      if (next === null) {
        return {
          isValid: false,
          invalidReason: 'Completed refund total exceeds safe numeric bounds.',
          completedCents: null,
          pendingCents: null,
          failedCents: null,
          completedCount: 0,
          pendingCount: 0,
          failedCount: 0,
        };
      }
      completedCents = next;
      completedCount += 1;
    } else if (status === 'PENDING') {
      const next = safeAddCents(pendingCents, cents);
      if (next === null) {
        return {
          isValid: false,
          invalidReason: 'Pending refund total exceeds safe numeric bounds.',
          completedCents: null,
          pendingCents: null,
          failedCents: null,
          completedCount: 0,
          pendingCount: 0,
          failedCount: 0,
        };
      }
      pendingCents = next;
      pendingCount += 1;
    } else if (status === 'FAILED') {
      const next = safeAddCents(failedCents, cents);
      if (next === null) {
        return {
          isValid: false,
          invalidReason: 'Failed refund total exceeds safe numeric bounds.',
          completedCents: null,
          pendingCents: null,
          failedCents: null,
          completedCount: 0,
          pendingCount: 0,
          failedCount: 0,
        };
      }
      failedCents = next;
      failedCount += 1;
    }
  }

  return {
    isValid: true,
    invalidReason: null,
    completedCents,
    pendingCents,
    failedCents,
    completedCount,
    pendingCount,
    failedCount,
  };
}

export const computeRefundTotalsBreakdown = computeAdminRefundTotalsBreakdown;

function checkPaymentStatusVsRefundLedgerConsistency(
  payment: PaymentDto,
  amountCents: number,
  refundedCents: number,
  balanceCents: number | null,
  breakdown: AdminRefundTotalsBreakdown,
): string | null {
  if (!breakdown.isValid || breakdown.completedCents === null) {
    return breakdown.invalidReason ?? 'Refund ledger could not be verified.';
  }
  if (breakdown.completedCents > amountCents) {
    return 'Completed refund records exceed the original payment amount.';
  }
  if (breakdown.completedCents !== refundedCents) {
    return 'Completed refund ledger sum does not match the recorded payment refunded total.';
  }
  if (balanceCents !== null && safeAddCents(refundedCents, balanceCents) !== amountCents) {
    return 'Recorded refundable balance does not match payment amount minus refunded total.';
  }

  const status = payment.status;
  if (UNSETTLED_PAYMENT_STATUSES.has(status)) {
    if (
      refundedCents > 0 ||
      breakdown.completedCount > 0 ||
      breakdown.pendingCount > 0 ||
      breakdown.failedCount > 0
    ) {
      return `Payment in ${status} status cannot hold completed or active refund records.`;
    }
    return null;
  }

  if (status === 'COMPLETED') {
    if (
      refundedCents > 0 ||
      breakdown.completedCount > 0 ||
      breakdown.pendingCount > 0 ||
      breakdown.failedCount > 0
    ) {
      return 'Payment status COMPLETED contradicts existing refunded totals or refund records.';
    }
    return null;
  }

  if (status === 'REFUNDED') {
    if (
      refundedCents !== amountCents ||
      (balanceCents !== null && balanceCents !== 0) ||
      breakdown.completedCents !== amountCents ||
      breakdown.pendingCount > 0
    ) {
      return 'Fully refunded payment contradicts recorded balances or pending/incomplete refund rows.';
    }
    return null;
  }

  if (status === 'PARTIALLY_REFUNDED') {
    if (
      refundedCents <= 0 ||
      refundedCents >= amountCents ||
      (balanceCents !== null && balanceCents <= 0) ||
      breakdown.completedCount === 0 ||
      breakdown.completedCents !== refundedCents
    ) {
      return 'Partially refunded payment requires non-zero partial completed refunds less than the original payment amount.';
    }
    return null;
  }

  if (status === 'REFUND_PENDING') {
    if (refundedCents >= amountCents || breakdown.pendingCount === 0) {
      return 'Refund pending status contradicts completed amounts or lacks a pending refund record.';
    }
    return null;
  }

  if (status === 'REFUND_FAILED') {
    if (refundedCents >= amountCents || breakdown.failedCount === 0) {
      return 'Refund failed status contradicts completed amounts or lacks a failed refund record.';
    }
    return null;
  }

  return 'Unrecognized payment status prevents automated refund consistency confirmation.';
}

/**
 * Reconciles parent payment amounts, status semantics, embedded refunds, and independent
 * `/api/payments/{id}/refunds` records without silently deduplicating or auto-healing mismatches.
 */
export function reconcileAdminPaymentRefunds(
  payment: PaymentDto,
  fetchedRefunds: readonly PaymentRefundDto[] | null,
  fetchFailed = false,
): PaymentDetailRefundSyncState {
  const currency = typeof payment.currency === 'string' ? payment.currency.trim().toUpperCase() : '';
  const amountCents = parseExactBackendCents(payment.amount, { allowZero: false });
  const refundedCents = parseExactBackendCents(payment.refundedAmount ?? 0, { allowZero: true });
  const balanceCents =
    payment.refundableBalance === undefined || payment.refundableBalance === null
      ? null
      : parseExactBackendCents(payment.refundableBalance, { allowZero: true });

  if (currency !== 'USD' || amountCents === null || refundedCents === null) {
    return {
      status: 'contradictory',
      refunds: [],
      refundAmountsVerified: false,
      notice:
        'Payment monetary figures or currency failed validation. Refund totals cannot be verified.',
    };
  }

  const embedded = Array.isArray(payment.refunds) ? payment.refunds : [];
  const ctx = {
    expectedPaymentId: payment.id,
    expectedOrderId: payment.orderId,
    expectedCurrency: currency,
  };
  const embeddedBreakdown = computeAdminRefundTotalsBreakdown(embedded, ctx);

  if (fetchedRefunds === null) {
    if (!embeddedBreakdown.isValid) {
      return {
        status: 'contradictory',
        refunds: [],
        refundAmountsVerified: false,
        notice: embeddedBreakdown.invalidReason,
      };
    }

    if (embedded.length > 0 || !fetchFailed) {
      const embeddedMismatch = checkPaymentStatusVsRefundLedgerConsistency(
        payment,
        amountCents,
        refundedCents,
        balanceCents,
        embeddedBreakdown,
      );
      if (embeddedMismatch && (!fetchFailed || embedded.length > 0)) {
        return {
          status: 'contradictory',
          refunds: embedded,
          refundAmountsVerified: false,
          notice: embeddedMismatch,
        };
      }
    }

    if (!fetchFailed && !hasRefundSignal(payment)) {
      return {
        status: 'embedded',
        refunds: embedded,
        refundAmountsVerified: true,
        notice: null,
      };
    }

    return {
      status: 'unavailable',
      refunds: embeddedBreakdown.isValid ? embedded : [],
      refundAmountsVerified: false,
      notice:
        'Independent refund verification is currently unavailable; displayed figures are unverified.',
    };
  }

  const fetchedBreakdown = computeAdminRefundTotalsBreakdown(fetchedRefunds, ctx);
  if (!fetchedBreakdown.isValid) {
    return {
      status: 'contradictory',
      refunds: [],
      refundAmountsVerified: false,
      notice: fetchedBreakdown.invalidReason,
    };
  }

  if (!embeddedBreakdown.isValid) {
    return {
      status: 'contradictory',
      refunds: [],
      refundAmountsVerified: false,
      notice:
        embeddedBreakdown.invalidReason ??
        'Embedded payment refund records failed validation.',
    };
  }

  if (embedded.length > 0) {
    const embeddedSig = embedded
      .map(
        (r) =>
          `${r.id}:${r.refundReference.trim()}:${r.status.trim().toUpperCase()}:${parseExactBackendCents(r.amount)}`,
      )
      .sort()
      .join('|');
    const fetchedSig = fetchedRefunds
      .map(
        (r) =>
          `${r.id}:${r.refundReference.trim()}:${r.status.trim().toUpperCase()}:${parseExactBackendCents(r.amount)}`,
      )
      .sort()
      .join('|');
    if (embeddedSig !== fetchedSig) {
      return {
        status: 'contradictory',
        refunds: [],
        refundAmountsVerified: false,
        notice:
          'Embedded payment refund records differ from the independent refund ledger. Figures withheld until reconciled.',
      };
    }
  }

  const contradiction = checkPaymentStatusVsRefundLedgerConsistency(
    payment,
    amountCents,
    refundedCents,
    balanceCents,
    fetchedBreakdown,
  );
  if (contradiction) {
    return {
      status: 'contradictory',
      refunds: fetchedRefunds,
      refundAmountsVerified: false,
      notice: contradiction,
    };
  }

  if (
    payment.status === 'REFUND_PENDING' ||
    payment.status === 'REFUND_FAILED' ||
    fetchedBreakdown.pendingCount > 0 ||
    fetchedBreakdown.failedCount > 0
  ) {
    const pendingExists = payment.status === 'REFUND_PENDING' || fetchedBreakdown.pendingCount > 0;
    return {
      status: 'verified',
      refunds: fetchedRefunds,
      refundAmountsVerified: false,
      notice: pendingExists
        ? 'A refund request is currently pending verification; completed historical refunds (if any) remain preserved separately.'
        : 'A refund attempt failed and is disclosed separately; settled payment figures reflect confirmed transactions only.',
    };
  }

  return {
    status: 'verified',
    refunds: fetchedRefunds,
    refundAmountsVerified: true,
    notice: null,
  };
}

/**
 * Formats status-aware financial figures so unsettled, failed, unknown, pending-refund, and
 * unverified records never present raw `refundableBalance` as available refund funds.
 */
export function buildAdminPaymentMonetarySummary(
  payment: PaymentDto,
  refundSync: PaymentDetailRefundSyncState | null,
): AdminPaymentMonetaryView {
  const base = buildPaymentMonetarySummary(payment);
  const currency = typeof payment.currency === 'string' ? payment.currency.trim().toUpperCase() : '';
  const amountCents = parseExactBackendCents(payment.amount, { allowZero: false });
  const refundedCents = parseExactBackendCents(payment.refundedAmount ?? 0, { allowZero: true });
  const balanceCents =
    payment.refundableBalance === undefined || payment.refundableBalance === null
      ? amountCents !== null && refundedCents !== null && refundedCents <= amountCents
        ? amountCents - refundedCents
        : null
      : parseExactBackendCents(payment.refundableBalance, { allowZero: true });

  const numbersConsistent =
    currency === 'USD' &&
    amountCents !== null &&
    refundedCents !== null &&
    balanceCents !== null &&
    refundedCents <= amountCents &&
    safeAddCents(refundedCents, balanceCents) === amountCents;

  const isContradictoryOrUnverified =
    !numbersConsistent ||
    refundSync?.status === 'contradictory' ||
    (refundSync?.status === 'unavailable' && hasRefundSignal(payment));

  const isMonetaryConsistent = numbersConsistent && refundSync?.status !== 'contradictory';
  const balFormatted = balanceCents !== null ? formatCentsUsd(balanceCents) : 'Unverified';
  const refFormatted = refundedCents !== null ? formatCentsUsd(refundedCents) : 'Unverified';

  if (isContradictoryOrUnverified) {
    const label =
      refundSync?.status === 'contradictory' || !numbersConsistent
        ? 'Contradictory totals'
        : 'Verification unavailable';
    return {
      base: { ...base, isMonetaryConsistent },
      showNumericRefundableBalance: false,
      isSettledPayment: !UNSETTLED_PAYMENT_STATUSES.has(payment.status),
      isMonetaryConsistent,
      listBalanceLabel: label,
      mobileBalanceLabel: 'Refund Availability',
      mobileBalanceValue: label,
      detailBalanceLabel: 'Remaining Financial Balance',
      detailBalanceDisplay: `${label} — refund eligibility unavailable`,
      eligibilityDisclosure:
        'Refund eligibility unavailable while monetary or refund ledger verification is incomplete or contradictory.',
    };
  }

  switch (payment.status) {
    case 'INITIATED':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: false,
        isMonetaryConsistent,
        listBalanceLabel: 'Not settled',
        mobileBalanceLabel: 'Settlement Status',
        mobileBalanceValue: 'Not settled',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Not settled — refund unavailable',
        eligibilityDisclosure: 'Attempted payment only — not settled.',
      };
    case 'PENDING':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: false,
        isMonetaryConsistent,
        listBalanceLabel: 'Refund unavailable',
        mobileBalanceLabel: 'Refund Availability',
        mobileBalanceValue: 'Awaiting settlement',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Refund unavailable (awaiting settlement)',
        eligibilityDisclosure: 'Payment is awaiting settlement; refund is unavailable.',
      };
    case 'PROCESSING':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: false,
        isMonetaryConsistent,
        listBalanceLabel: 'Refund unavailable',
        mobileBalanceLabel: 'Refund Availability',
        mobileBalanceValue: 'Settlement in progress',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Refund unavailable (settlement in progress)',
        eligibilityDisclosure: 'Settlement is in progress; refund is unavailable.',
      };
    case 'FAILED':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: false,
        isMonetaryConsistent,
        listBalanceLabel: 'Not refundable',
        mobileBalanceLabel: 'Refund Availability',
        mobileBalanceValue: 'Not refundable',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Not refundable (payment not settled)',
        eligibilityDisclosure: 'Attempted amount did not settle; not refundable.',
      };
    case 'UNKNOWN':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: false,
        isMonetaryConsistent,
        listBalanceLabel: 'Outcome unconfirmed',
        mobileBalanceLabel: 'Refund Availability',
        mobileBalanceValue: 'Outcome unconfirmed',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Refund unavailable (outcome unconfirmed)',
        eligibilityDisclosure: 'Gateway outcome unconfirmed; refund availability is unavailable.',
      };
    case 'COMPLETED': {
      const unverified = refundSync === null;
      return {
        base,
        showNumericRefundableBalance: true,
        isSettledPayment: true,
        isMonetaryConsistent,
        listBalanceLabel: unverified
          ? `Reported bal.: ${balFormatted}`
          : `Remaining bal.: ${balFormatted}`,
        mobileBalanceLabel: unverified ? 'Reported Bal.' : 'Remaining Bal.',
        mobileBalanceValue: unverified
          ? `${balFormatted} (inspect to verify)`
          : `${balFormatted} (check eligibility)`,
        detailBalanceLabel: 'Remaining Financial Balance',
        detailBalanceDisplay: `${balFormatted} (subject to eligibility)`,
        eligibilityDisclosure:
          'Calculated remaining financial balance is subject to backend refund eligibility rules.',
      };
    }
    case 'PARTIALLY_REFUNDED': {
      const unverified = refundSync === null;
      return {
        base,
        showNumericRefundableBalance: true,
        isSettledPayment: true,
        isMonetaryConsistent,
        listBalanceLabel: unverified
          ? `Refunded: ${refFormatted} · Reported bal: ${balFormatted}`
          : `Refunded: ${refFormatted} · Bal: ${balFormatted}`,
        mobileBalanceLabel: unverified ? 'Refunded / Reported' : 'Refunded / Bal.',
        mobileBalanceValue: `${refFormatted} / ${balFormatted}`,
        detailBalanceLabel: 'Remaining Financial Balance',
        detailBalanceDisplay: `${balFormatted} (remaining financial balance)`,
        eligibilityDisclosure:
          'Remaining financial balance reflects confirmed refunds only and remains subject to eligibility review.',
      };
    }
    case 'REFUNDED':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: true,
        isMonetaryConsistent,
        listBalanceLabel: `Refunded: ${refFormatted} ($0.00 bal.)`,
        mobileBalanceLabel: 'Refunded / Bal.',
        mobileBalanceValue: `${refFormatted} / $0.00`,
        detailBalanceLabel: 'Remaining Financial Balance',
        detailBalanceDisplay: '$0.00 (fully refunded)',
        eligibilityDisclosure: 'Payment is fully refunded with zero remaining balance.',
      };
    case 'REFUND_PENDING':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: true,
        isMonetaryConsistent,
        listBalanceLabel:
          (refundedCents ?? 0) > 0
            ? `Refunded: ${refFormatted} · Pending review`
            : 'Refund verification pending',
        mobileBalanceLabel: 'Refund Status',
        mobileBalanceValue: 'Refund verification pending',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Refund verification pending (no additional eligibility implied)',
        eligibilityDisclosure:
          'A refund outcome is pending; no additional refund eligibility is implied until resolved.',
      };
    case 'REFUND_FAILED':
      return {
        base,
        showNumericRefundableBalance: false,
        isSettledPayment: true,
        isMonetaryConsistent,
        listBalanceLabel:
          (refundedCents ?? 0) > 0
            ? `Refunded: ${refFormatted} · Refund failed`
            : 'Settled · Failed refund disclosed',
        mobileBalanceLabel: 'Refund Status',
        mobileBalanceValue: 'Settled (failed refund disclosed)',
        detailBalanceLabel: 'Remaining Financial Balance',
        detailBalanceDisplay: `${balFormatted} (review eligibility before any new refund)`,
        eligibilityDisclosure:
          'Original settled payment preserved; failed refund disclosed. Refund eligibility requires review.',
      };
    default:
      return {
        base: { ...base, isMonetaryConsistent: false },
        showNumericRefundableBalance: false,
        isSettledPayment: false,
        isMonetaryConsistent: false,
        listBalanceLabel: 'Refund eligibility unavailable',
        mobileBalanceLabel: 'Refund Availability',
        mobileBalanceValue: 'Eligibility unavailable',
        detailBalanceLabel: 'Refund Availability',
        detailBalanceDisplay: 'Refund eligibility unavailable',
        eligibilityDisclosure: 'Unrecognized payment status; refund eligibility is unavailable.',
      };
  }
}

export function isValidAdminOrderForVerification(raw: unknown): raw is OrderDto {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const o = raw as Partial<OrderDto>;
  const totalCents = parseExactBackendCents(o.finalAmount, { allowZero: false });
  return (
    typeof o.id === 'number' &&
    Number.isSafeInteger(o.id) &&
    o.id >= 1 &&
    typeof o.customerId === 'number' &&
    Number.isSafeInteger(o.customerId) &&
    o.customerId >= 1 &&
    typeof o.orderNumber === 'string' &&
    o.orderNumber.trim().length > 0 &&
    totalCents !== null &&
    typeof o.orderStatus === 'string' &&
    isKnownOrderStatus(o.orderStatus) &&
    typeof o.paymentStatus === 'string' &&
    isKnownOrderPaymentStatus(o.paymentStatus) &&
    typeof o.inventoryStatus === 'string' &&
    isKnownOrderInventoryStatus(o.inventoryStatus) &&
    typeof o.paymentClaimStatus === 'string' &&
    isKnownOrderPaymentClaimStatus(o.paymentClaimStatus) &&
    typeof o.reconciliationStatus === 'string' &&
    isKnownOrderReconciliationStatus(o.reconciliationStatus)
  );
}

/**
 * Compares authoritative Payment Service and Order Service records for the selected payment,
 * surfacing ID/customer/amount mismatches, deferred refund-to-order divergence, and pending
 * physical inventory deduction without mutating either record.
 */
export function evaluateAdminPaymentOrderLink(
  payment: PaymentDto,
  order: OrderDto,
): AdminPaymentOrderVerification {
  if (order.id !== payment.orderId || order.customerId !== payment.customerId) {
    return {
      status: 'mismatch',
      order,
      message:
        'Associated order identity or customer identifier does not match this payment record.',
      hasRefundToOrderDivergence: false,
      isInventoryDeducted: false,
      linkedOrderPaymentBadge: null,
    };
  }

  const paymentCents = parseExactBackendCents(payment.amount, { allowZero: false });
  const orderCents = parseExactBackendCents(order.finalAmount, { allowZero: false });
  if (paymentCents === null || orderCents === null || paymentCents !== orderCents) {
    return {
      status: 'mismatch',
      order,
      message:
        'Recorded payment amount does not match the associated order final total.',
      hasRefundToOrderDivergence: false,
      isInventoryDeducted: order.inventoryStatus === 'CONFIRMED',
      linkedOrderPaymentBadge: describeLinkedOrderPayment(order, payment).badge,
    };
  }

  const isInventoryDeducted = order.inventoryStatus === 'CONFIRMED';
  const refundActivity = hasRefundSignal(payment);
  const hasRefundToOrderDivergence =
    refundActivity &&
    order.paymentStatus === 'COMPLETED' &&
    (payment.status === 'PARTIALLY_REFUNDED' ||
      payment.status === 'REFUNDED' ||
      payment.status === 'REFUND_PENDING' ||
      payment.status === 'REFUND_FAILED' ||
      (payment.refundedAmount ?? 0) > 0);

  let message: string | null = null;
  if (hasRefundToOrderDivergence) {
    message =
      'Refund activity exists in Payment Service while the order still reports payment status COMPLETED; refund-to-order synchronization is not automatic here.';
  } else if (
    payment.status === 'COMPLETED' &&
    !isInventoryDeducted &&
    order.orderStatus !== 'CANCELLED' &&
    order.orderStatus !== 'FAILED'
  ) {
    message =
      'Payment is settled while physical inventory deduction has not reached CONFIRMED; order fulfillment remains blocked until inventory confirms.';
  } else if (order.reconciliationStatus === 'INVENTORY_RECONCILIATION_REQUIRED') {
    message =
      'Order reports INVENTORY_RECONCILIATION_REQUIRED; fulfillment remains blocked until the inventory discrepancy is resolved.';
  }

  return {
    status: 'verified',
    order,
    message,
    hasRefundToOrderDivergence,
    isInventoryDeducted,
    linkedOrderPaymentBadge: describeLinkedOrderPayment(order, payment).badge,
  };
}

/**
 * Produces concise operational attention banners for pending, failed, unknown,
 * dispatch-lagged, or financially contradictory payments without recommending
 * unverified outcomes or client-side mutation shortcuts.
 */
export function resolveAdminOperationalAttention(
  payment: PaymentDto,
  monetary: PaymentMonetarySummary,
  refundSync: PaymentDetailRefundSyncState | null,
  orderVerification: AdminPaymentOrderVerification | null,
  txVerification?: AdminTransactionLedgerVerification | null,
): readonly AdminPaymentAttentionItem[] {
  const items: AdminPaymentAttentionItem[] = [];

  if (!isKnownPaymentRecordStatus(payment.status)) {
    items.push({
      severity: 'warning',
      title: 'Unrecognized Payment Status',
      message: `Recorded status "${payment.status}" is not recognized. Verify payment records before acting.`,
    });
  }

  if (!monetary.isMonetaryConsistent) {
    items.push({
      severity: 'error',
      title: 'Contradictory Monetary Totals',
      message:
        'Recorded payment amount, refunded total, and remaining financial balance are not consistent. These figures are withheld from verified reporting.',
    });
  }

  if (txVerification?.status === 'invalid') {
    items.push({
      severity: 'error',
      title: 'Invalid Transaction Ledger',
      message:
        txVerification.message ??
        'Transaction ledger contains duplicate or invalid entries and cannot be treated as verified.',
    });
  }

  if (refundSync && (refundSync.status === 'contradictory' || refundSync.status === 'unavailable')) {
    items.push({
      severity: refundSync.status === 'contradictory' ? 'error' : 'warning',
      title:
        refundSync.status === 'contradictory'
          ? 'Contradictory Refund Ledger'
          : 'Refund Verification Unavailable',
      message:
        refundSync.notice ??
        'Independent refund records could not be reconciled against the payment summary.',
    });
  }

  if (payment.status === 'PROCESSING' || payment.status === 'PENDING' || payment.status === 'INITIATED') {
    items.push({
      severity: 'info',
      title: 'Settlement Still In Progress',
      message: 'Payment settlement has not completed. Refund actions are unavailable.',
    });
  } else if (payment.status === 'FAILED') {
    items.push({
      severity: 'error',
      title: 'Payment Attempt Failed',
      message: payment.failureReason
        ? payment.failureReason
        : 'This payment attempt did not settle and is not refundable.',
    });
  } else if (payment.status === 'UNKNOWN') {
    items.push({
      severity: 'warning',
      title: 'Gateway Outcome Unknown',
      message:
        'Payment outcome could not be confirmed. Verify gateway reconciliation before fulfillment; no manual settlement or retry is available here.',
    });
  } else if (payment.status === 'REFUND_PENDING') {
    items.push({
      severity: 'info',
      title: 'Refund Pending Confirmation',
      message:
        'A refund request is pending confirmation. Confirmed historical refunds (if any) remain recorded separately; no additional refund eligibility is implied.',
    });
  } else if (payment.status === 'REFUND_FAILED') {
    items.push({
      severity: 'error',
      title: 'Refund Attempt Failed',
      message:
        payment.failureReason ??
        'The latest refund attempt failed. The original settled payment remains valid and any prior completed partial refunds remain intact.',
    });
  }

  if (
    payment.eventDispatchStatus &&
    (!isKnownEventDispatchStatus(payment.eventDispatchStatus) ||
      payment.eventDispatchStatus === 'PENDING' ||
      payment.eventDispatchStatus === 'FAILED')
  ) {
    items.push({
      severity: payment.eventDispatchStatus === 'FAILED' ? 'error' : 'warning',
      title:
        payment.eventDispatchStatus === 'FAILED'
          ? 'Notification / Order Event Dispatch Failed'
          : payment.eventDispatchStatus === 'PENDING'
            ? 'Notification / Order Event Dispatch Pending'
            : 'Event Dispatch Status Unrecognized',
      message:
        payment.eventError ??
        'Downstream order or notification delivery may still be pending completion.',
    });
  }

  if (
    orderVerification &&
    orderVerification.status !== 'idle' &&
    orderVerification.status !== 'loading'
  ) {
    if (orderVerification.status === 'mismatch') {
      items.push({
        severity: 'error',
        title: 'Associated Order Mismatch',
        message: orderVerification.message ?? 'Order verification detected mismatched values.',
      });
    } else if (
      orderVerification.status === 'unavailable' ||
      orderVerification.status === 'not-found' ||
      orderVerification.status === 'forbidden'
    ) {
      items.push({
        severity: 'warning',
        title: 'Order Verification Incomplete',
        message:
          orderVerification.message ??
          'Associated order state could not be verified at this time.',
      });
    } else if (orderVerification.message) {
      items.push({
        severity: orderVerification.hasRefundToOrderDivergence ? 'warning' : 'info',
        title: orderVerification.hasRefundToOrderDivergence
          ? 'Refund vs Order Status Note'
          : 'Fulfillment Inventory Note',
        message: orderVerification.message,
      });
    }
  }

  return items;
}

const REFUNDABLE_PAYMENT_STATUSES = new Set<string>([
  'COMPLETED',
  'PARTIALLY_REFUNDED',
  'REFUND_FAILED',
]);

/**
 * Authoritative client-side refund eligibility gate matching PaymentService backend invariants.
 * Fails closed whenever refund ledger verification is missing/contradictory, a pending refund exists,
 * monetary totals diverge, order verification reports a mismatch, or an unresolved recovery attempt is active.
 */
export function evaluateAdminRefundEligibility(
  payment: PaymentDto | null,
  refundSync: PaymentDetailRefundSyncState | null,
  refundBreakdown: AdminRefundTotalsBreakdown | null,
  monetaryView: AdminPaymentMonetaryView | null,
  orderVerification: AdminPaymentOrderVerification | null,
  options: {
    readonly mutating?: boolean;
    readonly unresolvedBlocked?: boolean;
    readonly registryCorrupted?: boolean;
  } = {},
): AdminRefundEligibility {
  const ineligible = (reason: string): AdminRefundEligibility => ({
    eligible: false,
    canPartialRefund: false,
    canFullRefund: false,
    remainingBalanceCents: null,
    originalAmountCents: null,
    refundedAmountCents: null,
    hasPriorFailedRefund: false,
    reason,
  });

  if (!payment || !monetaryView) {
    return ineligible('Select and load a payment record to evaluate refund eligibility.');
  }
  if (options.registryCorrupted) {
    return ineligible(
      'Local refund recovery storage is corrupted. Refresh payments and acknowledge recovery notice before issuing refunds.',
    );
  }
  if (options.unresolvedBlocked) {
    return ineligible(
      'An interrupted refund attempt requires verification before initiating another refund for this payment.',
    );
  }
  if (options.mutating) {
    return ineligible('A refund request is currently in progress.');
  }

  const currency = typeof payment.currency === 'string' ? payment.currency.trim().toUpperCase() : '';
  if (currency !== 'USD') {
    return ineligible(`Unsupported payment currency "${payment.currency}" — only USD refunds are supported.`);
  }

  if (!monetaryView.isMonetaryConsistent) {
    return ineligible(
      'Refund initiation is blocked because payment monetary figures contain inconsistencies.',
    );
  }

  if (!refundSync || refundSync.status !== 'verified') {
    const msg =
      refundSync?.status === 'contradictory'
        ? 'Refund initiation is blocked while the refund ledger contains contradictory records.'
        : 'Refund initiation is disabled until independent refund verification completes.';
    return ineligible(msg);
  }

  if (!refundBreakdown || !refundBreakdown.isValid) {
    return ineligible('Refund ledger breakdown is unverified; inspect records before issuing refunds.');
  }

  if (refundBreakdown.pendingCount > 0 || payment.status === 'REFUND_PENDING') {
    return ineligible('A refund attempt is already pending confirmation for this payment.');
  }

  if (!REFUNDABLE_PAYMENT_STATUSES.has(payment.status)) {
    switch (payment.status) {
      case 'REFUNDED':
        return ineligible('Payment has already been fully refunded ($0.00 remaining).');
      case 'FAILED':
        return ineligible('Failed payments were never settled and cannot be refunded.');
      case 'INITIATED':
      case 'PENDING':
      case 'PROCESSING':
        return ineligible('Payment settlement has not completed yet; refunds are unavailable.');
      case 'UNKNOWN':
        return ineligible('Payment gateway outcome is unconfirmed; refunds are disabled.');
      default:
        return ineligible(`Payment in status "${payment.status}" is not eligible for refund.`);
    }
  }

  if (orderVerification?.status === 'mismatch') {
    return ineligible(
      'Associated order verification detected a customer or amount mismatch; resolve mismatch before refunding.',
    );
  }

  const originalAmountCents = parseExactBackendCents(payment.amount, { allowZero: false });
  const refundedAmountCents = parseExactBackendCents(payment.refundedAmount ?? 0, {
    allowZero: true,
  });
  const remainingBalanceCents =
    payment.refundableBalance === undefined || payment.refundableBalance === null
      ? originalAmountCents !== null &&
        refundedAmountCents !== null &&
        refundedAmountCents <= originalAmountCents
        ? originalAmountCents - refundedAmountCents
        : null
      : parseExactBackendCents(payment.refundableBalance, { allowZero: true });
  if (remainingBalanceCents === null || remainingBalanceCents <= 0) {
    return ineligible('No remaining refundable balance is available.');
  }

  return {
    eligible: true,
    canPartialRefund: remainingBalanceCents > 1,
    canFullRefund: true,
    remainingBalanceCents,
    originalAmountCents,
    refundedAmountCents,
    hasPriorFailedRefund:
      payment.status === 'REFUND_FAILED' || refundBreakdown.failedCount > 0,
    reason: null,
  };
}

export const ADMIN_PAYMENT_STATUS_FILTER_OPTIONS = PAYMENT_RECORD_STATUS_VALUES;
