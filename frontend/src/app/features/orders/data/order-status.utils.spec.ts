import { OrderDto } from './order.model';
import {
  compareReviewedVsAuthoritativeOrder,
  evaluatePaymentEligibility,
  isSelfCancelEligible,
} from './order-status.utils';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 10,
    orderNumber: 'ORD-10',
    customerId: 7,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    inventoryStatus: 'RESERVED',
    shippingAddress: '420 Mercer St, NY',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 1,
        productName: 'Headphones',
        productSku: 'ELEC-001',
        quantity: 1,
        unitPrice: 100,
        subtotal: 100,
        reservationStatus: 'RESERVED',
      },
    ],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

describe('order-status.utils', () => {
  it('enforces all PaymentService preconditions before allowing Continue to Payment', () => {
    expect(evaluatePaymentEligibility(makeOrder(), 7).eligible).toBe(true);
    expect(evaluatePaymentEligibility(makeOrder({ inventoryStatus: 'PENDING' }), 7).eligible).toBe(false);
    expect(
      evaluatePaymentEligibility(makeOrder({ inventoryStatus: 'PARTIALLY_RESERVED' }), 7).eligible,
    ).toBe(false);
    expect(evaluatePaymentEligibility(makeOrder({ orderStatus: 'CANCELLED' }), 7).eligible).toBe(false);
    expect(evaluatePaymentEligibility(makeOrder({ paymentStatus: 'COMPLETED' }), 7).eligible).toBe(false);
    expect(evaluatePaymentEligibility(makeOrder({ orderStatus: 'FUTURE_UNKNOWN' }), 7).eligible).toBe(false);
    expect(evaluatePaymentEligibility(makeOrder(), 999).eligible).toBe(false);

    expect(
      evaluatePaymentEligibility(makeOrder(), 7, { hasItemDiscrepancy: true }).eligible,
    ).toBe(false);
    expect(
      evaluatePaymentEligibility(makeOrder(), 7, {
        hasAmountChanged: true,
        amountChangeAcknowledged: false,
      }).eligible,
    ).toBe(false);
    expect(
      evaluatePaymentEligibility(makeOrder(), 7, {
        hasAmountChanged: true,
        amountChangeAcknowledged: true,
      }).eligible,
    ).toBe(true);
  });

  it('compares reviewed snapshots against authoritative server order lines and totals', () => {
    const order = makeOrder({
      totalAmount: 110,
      taxAmount: 19.8,
      shippingAmount: 0,
      finalAmount: 129.8,
      items: [
        {
          id: 1,
          productId: 1,
          productName: 'Headphones',
          productSku: 'ELEC-001',
          quantity: 1,
          unitPrice: 110,
          subtotal: 110,
          reservationStatus: 'RESERVED',
        },
      ],
    });

    const priceOnlyDiff = compareReviewedVsAuthoritativeOrder(
      [{ productId: 1, sku: 'ELEC-001', name: 'Headphones', quantity: 1, unitPriceCents: 10000 }],
      {
        totalItems: 1,
        itemsSubtotalCents: 10000,
        shippingCents: 0,
        taxCents: 1800,
        finalAmountCents: 11800,
      },
      order,
    );
    expect(priceOnlyDiff.hasItemDiscrepancy).toBe(false);
    expect(priceOnlyDiff.hasAmountChanged).toBe(true);

    const qtyMismatch = compareReviewedVsAuthoritativeOrder(
      [{ productId: 1, sku: 'ELEC-001', name: 'Headphones', quantity: 2, unitPriceCents: 11000 }],
      {
        totalItems: 2,
        itemsSubtotalCents: 22000,
        shippingCents: 0,
        taxCents: 3960,
        finalAmountCents: 25960,
      },
      order,
    );
    expect(qtyMismatch.hasItemDiscrepancy).toBe(true);
  });

  it('restricts customer self-cancel strictly to unpaid PENDING owned orders', () => {
    expect(isSelfCancelEligible(makeOrder({ orderStatus: 'PENDING', paymentStatus: 'PENDING' }), 7)).toBe(true);
    expect(isSelfCancelEligible(makeOrder({ orderStatus: 'CONFIRMED', paymentStatus: 'COMPLETED' }), 7)).toBe(false);
    expect(isSelfCancelEligible(makeOrder({ orderStatus: 'PENDING', paymentStatus: 'COMPLETED' }), 7)).toBe(false);
    expect(isSelfCancelEligible(makeOrder({ orderStatus: 'PENDING', paymentStatus: 'PENDING' }), 8)).toBe(false);
  });
});
