import { registerLocaleData } from '@angular/common';
import localeIn from '@angular/common/locales/en-IN';

export const DEFAULT_LOCALE = 'en-IN';
export const DEFAULT_CURRENCY_CODE_VALUE = 'INR';
export const SUPPORTED_LEDGER_CURRENCIES: ReadonlySet<string> = new Set(['INR', 'USD']);

registerLocaleData(localeIn, DEFAULT_LOCALE);

const STRICT_DECIMAL_2_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
export const MAX_SAFE_WHOLE_DOLLARS = 90_071_992_547_409;

export function normalizeSupportedCurrency(
  raw: unknown,
  fallback: string = DEFAULT_CURRENCY_CODE_VALUE,
): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const normalized = raw.trim().toUpperCase();
  return normalized || fallback;
}

export function formatCurrencyAmount(
  amount: number,
  currency: string = DEFAULT_CURRENCY_CODE_VALUE,
  minimumFractionDigits = 2,
  maximumFractionDigits = 2,
): string {
  const resolvedCurrency = normalizeSupportedCurrency(currency);
  return new Intl.NumberFormat(DEFAULT_LOCALE, {
    style: 'currency',
    currency: resolvedCurrency,
    minimumFractionDigits,
    maximumFractionDigits,
  }).format(amount);
}

/**
 * Parses a decimal string with at most two fractional digits into integer minor units
 * (paise/cents) without floating-point drift or implicit rounding.
 */
export function parseDecimal2ToCents(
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
 * Parses an authoritative backend monetary number into exact integer minor units (paise/cents)
 * without silent rounding. Rejects non-finite, negative, non-numeric, scientific-notation,
 * over-precision (>2 decimal places), and unsafe integer values.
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

export function hasUniqueIdAndReference<T extends { readonly id: number }>(
  items: readonly T[],
  getReference: (item: T) => string,
  trimReference = false,
): boolean {
  const seenIds = new Set<number>();
  const seenRefs = new Set<string>();
  for (const item of items) {
    const rawRef = getReference(item);
    const ref = trimReference ? rawRef.trim() : rawRef;
    if (seenIds.has(item.id) || seenRefs.has(ref)) {
      return false;
    }
    seenIds.add(item.id);
    seenRefs.add(ref);
  }
  return true;
}
