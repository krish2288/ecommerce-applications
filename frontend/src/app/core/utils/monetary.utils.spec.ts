import { parseDecimal2ToCents, parseExactBackendCents } from './monetary.utils';

describe('monetary.utils', () => {
  it('parses exact 2-decimal backend amounts without silent rounding', () => {
    expect(parseExactBackendCents(118)).toBe(11800);
    expect(parseExactBackendCents(19.5)).toBe(1950);
    expect(parseExactBackendCents(19.99)).toBe(1999);
    expect(parseExactBackendCents(0, { allowZero: true })).toBe(0);
    expect(parseExactBackendCents(0, { allowZero: false })).toBeNull();
  });

  it('rejects negative, non-finite, scientific-notation, string, and >2-decimal values', () => {
    expect(parseExactBackendCents(10.999)).toBeNull();
    expect(parseExactBackendCents(0.001, { allowZero: true })).toBeNull();
    expect(parseExactBackendCents(-5, { allowZero: true })).toBeNull();
    expect(parseExactBackendCents(Number.NaN, { allowZero: true })).toBeNull();
    expect(parseExactBackendCents(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseExactBackendCents('10.00' as unknown)).toBeNull();
    expect(parseExactBackendCents(1e25)).toBeNull();
    expect(parseDecimal2ToCents('12.345', true)).toBeNull();
  });
});
