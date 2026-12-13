import { ParamMap } from '@angular/router';
import {
  ALLOWED_PAYMENT_HISTORY_SIZES,
  AllowedPaymentHistorySize,
  DEFAULT_PAYMENT_HISTORY_PAGE,
  DEFAULT_PAYMENT_HISTORY_SIZE,
  ParsedPaymentHistoryQuery,
  PaymentHistoryQuery,
} from './payment-history.model';

const STRICT_NON_NEGATIVE_INT_RE = /^(?:0|[1-9]\d*)$/;

function readRawParam(params: ParamMap | Record<string, unknown>, key: string): string | null {
  if (typeof (params as ParamMap).get === 'function') {
    return (params as ParamMap).get(key);
  }
  const value = (params as Record<string, unknown>)[key];
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'string' ? value : String(value);
}

function isAllowedSize(value: number): value is AllowedPaymentHistorySize {
  return (ALLOWED_PAYMENT_HISTORY_SIZES as readonly number[]).includes(value);
}

/**
 * Parses and normalizes `/account/payments?page=0&size=10` parameters strictly
 * within verified `PaymentController.getMyPayments` bounds (`page >= 0`, safe integers,
 * supported page sizes `[5, 10, 20, 50]` inside server limit `1..100`).
 */
export function parsePaymentHistoryQuery(
  params: ParamMap | Record<string, unknown>,
): ParsedPaymentHistoryQuery {
  const rawPage = readRawParam(params, 'page');
  const rawSize = readRawParam(params, 'size');

  let page = DEFAULT_PAYMENT_HISTORY_PAGE;
  let needsNormalization = false;

  if (rawPage !== null) {
    const trimmed = rawPage.trim();
    if (!STRICT_NON_NEGATIVE_INT_RE.test(trimmed)) {
      needsNormalization = true;
    } else {
      const parsed = Number(trimmed);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 100_000) {
        needsNormalization = true;
      } else {
        page = parsed;
        if (trimmed !== rawPage) {
          needsNormalization = true;
        }
      }
    }
  }

  let size: AllowedPaymentHistorySize = DEFAULT_PAYMENT_HISTORY_SIZE;
  if (rawSize !== null) {
    const trimmed = rawSize.trim();
    if (!STRICT_NON_NEGATIVE_INT_RE.test(trimmed)) {
      needsNormalization = true;
    } else {
      const parsed = Number(trimmed);
      if (!Number.isSafeInteger(parsed) || !isAllowedSize(parsed)) {
        needsNormalization = true;
      } else {
        size = parsed;
        if (trimmed !== rawSize) {
          needsNormalization = true;
        }
      }
    }
  }

  return {
    query: { page, size },
    needsNormalization,
  };
}

export function buildPaymentHistoryQueryParams(query: PaymentHistoryQuery): {
  readonly page: number;
  readonly size: AllowedPaymentHistorySize;
} {
  return {
    page: Math.max(0, Math.trunc(query.page)),
    size: isAllowedSize(query.size) ? query.size : DEFAULT_PAYMENT_HISTORY_SIZE,
  };
}

export function parseReturnPaymentsQuery(state: unknown): PaymentHistoryQuery | null {
  if (!state || typeof state !== 'object') {
    return null;
  }
  const raw = (state as { returnPaymentsQuery?: unknown }).returnPaymentsQuery;
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as { page?: unknown; size?: unknown };
  if (
    typeof candidate.page !== 'number' ||
    !Number.isSafeInteger(candidate.page) ||
    candidate.page < 0
  ) {
    return null;
  }
  if (
    typeof candidate.size !== 'number' ||
    !(ALLOWED_PAYMENT_HISTORY_SIZES as readonly number[]).includes(candidate.size)
  ) {
    return null;
  }
  return {
    page: candidate.page,
    size: candidate.size as AllowedPaymentHistorySize,
  };
}
