import { calculateCheckoutEstimate, toCentsHalfUp } from './checkout-pricing.utils';

describe('checkout-pricing.utils', () => {
  it('matches OrderService integer-safe HALF_UP tax and complimentary threshold at $182.48', () => {
    // 134.99 + 47.49 = 182.48; 18% tax = 32.8464 -> 32.85; free shipping >= 100 -> 215.33
    const result = calculateCheckoutEstimate([
      { unitPrice: 134.99, quantity: 1 },
      { unitPrice: 47.49, quantity: 1 },
    ]);

    expect(result).toEqual({
      totalItems: 2,
      itemsSubtotal: 182.48,
      estimatedShipping: 0,
      estimatedTax: 32.85,
      estimatedTotal: 215.33,
      qualifiesFreeShipping: true,
    });
  });

  it('handles exact $99.99 vs $100.00 threshold and HALF_UP half-cent rounding boundary', () => {
    const underThreshold = calculateCheckoutEstimate([{ unitPrice: 99.99, quantity: 1 }]);
    expect(underThreshold?.qualifiesFreeShipping).toBe(false);
    expect(underThreshold?.estimatedShipping).toBe(9.99);
    // 9999 * 18 = 179982 -> 1800 cents ($18.00); 99.99 + 18.00 + 9.99 = 127.98
    expect(underThreshold?.estimatedTax).toBe(18);
    expect(underThreshold?.estimatedTotal).toBe(127.98);

    const exactThreshold = calculateCheckoutEstimate([{ unitPrice: 100, quantity: 1 }]);
    expect(exactThreshold?.qualifiesFreeShipping).toBe(true);
    expect(exactThreshold?.estimatedShipping).toBe(0);
    expect(exactThreshold?.estimatedTax).toBe(18);
    expect(exactThreshold?.estimatedTotal).toBe(118);

    // Exact half-cent tie: $1.25 * 0.18 = 0.225 -> $0.23
    const halfCent = calculateCheckoutEstimate([{ unitPrice: 1.25, quantity: 1 }]);
    expect(halfCent?.estimatedTax).toBe(0.23);
  });

  it('multiplies quantity, accepts discounted final prices, and rejects invalid inputs', () => {
    const qtyScaled = calculateCheckoutEstimate([{ unitPrice: 71.99, quantity: 3 }]);
    expect(qtyScaled?.itemsSubtotal).toBe(215.97);
    expect(qtyScaled?.estimatedTax).toBe(38.87);
    expect(qtyScaled?.estimatedTotal).toBe(254.84);

    expect(toCentsHalfUp(0)).toBeNull();
    expect(toCentsHalfUp(-5)).toBeNull();
    expect(toCentsHalfUp(Number.NaN)).toBeNull();
    expect(calculateCheckoutEstimate([])).toBeNull();
    expect(calculateCheckoutEstimate([{ unitPrice: 0, quantity: 1 }])).toBeNull();
    expect(calculateCheckoutEstimate([{ unitPrice: 10, quantity: 0 }])).toBeNull();
    expect(calculateCheckoutEstimate([{ unitPrice: 10, quantity: 1001 }])).toBeNull();
  });
});
