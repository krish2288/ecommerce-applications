import {
  formatCurrencyAmount,
  hasUniqueIdAndReference,
  parseDecimal2ToCents,
  parseExactBackendCents,
  safeAddCents,
} from './monetary.utils';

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

  it('adds non-negative safe cent integers without overflow and validates unique id/reference pairs', () => {
    expect(safeAddCents(1999, 501)).toBe(2500);
    expect(safeAddCents(0, 0)).toBe(0);
    expect(safeAddCents(-1, 10)).toBeNull();
    expect(safeAddCents(10, 0.5)).toBeNull();
    expect(safeAddCents(Number.MAX_SAFE_INTEGER, 1)).toBeNull();

    const rows = [
      { id: 1, ref: 'REF-1' },
      { id: 2, ref: '  REF-1  ' },
    ];
    expect(hasUniqueIdAndReference(rows, (r) => r.ref, false)).toBe(true);
    expect(hasUniqueIdAndReference(rows, (r) => r.ref, true)).toBe(false);
    expect(
      hasUniqueIdAndReference(
        [
          { id: 1, ref: 'A' },
          { id: 1, ref: 'B' },
        ],
        (r) => r.ref,
      ),
    ).toBe(false);
  });

  it('formats INR with en-IN grouping (lakhs/crores) while preserving explicit historical USD display', () => {
    expect(formatCurrencyAmount(1499, 'INR')).toBe('₹1,499.00');
    expect(formatCurrencyAmount(125000, 'INR')).toBe('₹1,25,000.00');
    expect(formatCurrencyAmount(149.99, 'USD')).toBe('$149.99');
  });
});
