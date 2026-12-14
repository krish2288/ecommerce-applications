const STRICT_DECIMAL_2_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/;
export const MAX_SAFE_WHOLE_DOLLARS = 90_071_992_547_409;

/**
 * Parses a decimal string with at most two fractional digits into integer USD cents
 * without floating-point drift or implicit rounding.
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
 * Parses an authoritative backend monetary number into exact integer USD cents without
 * silent rounding. Rejects non-finite, negative, non-numeric, scientific-notation,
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
