import { ParamMap } from '@angular/router';
import {
  ALLOWED_ORDER_HISTORY_SIZES,
  AllowedOrderHistorySize,
  DEFAULT_ORDER_HISTORY_PAGE,
  DEFAULT_ORDER_HISTORY_SIZE,
  OrderHistoryQuery,
  ParsedOrderHistoryQuery,
} from './order-history.model';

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

function isAllowedSize(value: number): value is AllowedOrderHistorySize {
  return (ALLOWED_ORDER_HISTORY_SIZES as readonly number[]).includes(value);
}

/**
 * Parses and normalizes `/account/orders?page=0&size=10` parameters strictly
 * within verified `OrderController.getMyOrders` bounds (`page >= 0`, safe integers,
 * supported page sizes `[5, 10, 20, 50]` inside server limit `1..100`).
 */
export function parseOrderHistoryQuery(
  params: ParamMap | Record<string, unknown>,
): ParsedOrderHistoryQuery {
  const rawPage = readRawParam(params, 'page');
  const rawSize = readRawParam(params, 'size');

  let page = DEFAULT_ORDER_HISTORY_PAGE;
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

  let size: AllowedOrderHistorySize = DEFAULT_ORDER_HISTORY_SIZE;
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

export function buildOrderHistoryQueryParams(query: OrderHistoryQuery): {
  readonly page: number;
  readonly size: AllowedOrderHistorySize;
} {
  return {
    page: Math.max(0, Math.trunc(query.page)),
    size: isAllowedSize(query.size) ? query.size : DEFAULT_ORDER_HISTORY_SIZE,
  };
}
