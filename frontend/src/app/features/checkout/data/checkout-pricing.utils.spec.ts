import {
  calculateCheckoutEstimate,
  resolveItemGstRatePercent,
  toCentsHalfUp,
} from './checkout-pricing.utils';

describe('checkout-pricing.utils', () => {
  it('matches OrderService GST-inclusive HALF_UP extraction and free shipping threshold', () => {
    // 1499.00 + 683.48 = 2182.48 (>= 1999 -> free shipping); default 18% included GST = 2182.48 * 18 / 118 = 332.92
    const result = calculateCheckoutEstimate([
      { unitPrice: 1499, quantity: 1 },
      { unitPrice: 683.48, quantity: 1 },
    ]);

    expect(result).toEqual({
      totalItems: 2,
      itemsSubtotal: 2182.48,
      estimatedShipping: 0,
      estimatedTax: 332.92,
      estimatedTotal: 2182.48,
      qualifiesFreeShipping: true,
    });
  });

  it('handles product-specific 0%, 5%, 18% GST rates and composite shipping at threshold boundaries', () => {
    // Under threshold with standard 18%: 1998.99 + 99.00 = 2097.99; included GST = 2097.99 * 18 / 118 = 320.03
    const underThreshold = calculateCheckoutEstimate([{ unitPrice: 1998.99, quantity: 1 }]);
    expect(underThreshold?.qualifiesFreeShipping).toBe(false);
    expect(underThreshold?.estimatedShipping).toBe(99);
    expect(underThreshold?.estimatedTax).toBe(320.03);
    expect(underThreshold?.estimatedTotal).toBe(2097.99);

    // Exact threshold with standard 18%: 1999.00 + 0 shipping = 1999.00; included GST = 1999 * 18 / 118 = 304.93
    const exactThreshold = calculateCheckoutEstimate([{ unitPrice: 1999, quantity: 1 }]);
    expect(exactThreshold?.qualifiesFreeShipping).toBe(true);
    expect(exactThreshold?.estimatedShipping).toBe(0);
    expect(exactThreshold?.estimatedTax).toBe(304.93);
    expect(exactThreshold?.estimatedTotal).toBe(1999);

    // Exempt 0% book + ₹99 composite shipping -> 0 tax, total 810
    const bookOrder = calculateCheckoutEstimate([
      { unitPrice: 711, quantity: 1, sku: 'BK-001', categoryId: 4, categoryName: 'Books' },
    ]);
    expect(bookOrder?.estimatedTax).toBe(0);
    expect(bookOrder?.estimatedShipping).toBe(99);
    expect(bookOrder?.estimatedTotal).toBe(810);

    // Mixed 0% book (711) + 18% yoga mat (999) + 99 shipping -> proportional composite shipping tax 161.21
    const mixedOrder = calculateCheckoutEstimate([
      { unitPrice: 711, quantity: 1, sku: 'BK-001', categoryId: 4, categoryName: 'Books' },
      { unitPrice: 999, quantity: 1, sku: 'SPT-001', categoryId: 5, categoryName: 'Sports' },
    ]);
    expect(mixedOrder?.estimatedTax).toBe(161.21);
    expect(mixedOrder?.estimatedTotal).toBe(1809);

    // Clothing <= ₹2,625 inclusive (5%) vs > ₹2,625 (18%) and cookware/toy overrides
    expect(resolveItemGstRatePercent({ sku: 'CLO-002', categoryId: 2, unitPriceCents: 251_100 })).toBe(5);
    expect(resolveItemGstRatePercent({ sku: 'CLO-005', categoryId: 2, unitPriceCents: 399_200 })).toBe(18);
    expect(resolveItemGstRatePercent({ sku: 'HK-001', categoryId: 3, unitPriceCents: 479_200 })).toBe(5);
    expect(resolveItemGstRatePercent({ sku: 'TOY-001', categoryId: 7, unitPriceCents: 116_100 })).toBe(5);
    expect(resolveItemGstRatePercent({ sku: 'TOY-002', categoryId: 7, unitPriceCents: 152_100 })).toBe(18);
  });

  it('multiplies quantity, accepts discounted final prices, and rejects invalid inputs', () => {
    const qtyScaled = calculateCheckoutEstimate([
      { unitPrice: 711, quantity: 3, sku: 'BK-001', categoryId: 4 },
    ]);
    expect(qtyScaled?.itemsSubtotal).toBe(2133);
    expect(qtyScaled?.estimatedTax).toBe(0);
    expect(qtyScaled?.estimatedTotal).toBe(2133);

    expect(toCentsHalfUp(0)).toBeNull();
    expect(toCentsHalfUp(-5)).toBeNull();
    expect(toCentsHalfUp(Number.NaN)).toBeNull();
    expect(calculateCheckoutEstimate([])).toBeNull();
    expect(calculateCheckoutEstimate([{ unitPrice: 0, quantity: 1 }])).toBeNull();
    expect(calculateCheckoutEstimate([{ unitPrice: 10, quantity: 0 }])).toBeNull();
    expect(calculateCheckoutEstimate([{ unitPrice: 10, quantity: 1001 }])).toBeNull();
  });
});
