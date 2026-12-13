import { PaymentDto, PaymentLookupOutcome } from '../../payments/data/payment.model';
import {
  evaluateCancellationEligibility,
  evaluateOrderDetailPayment,
  parseStrictOrderDetailId,
} from './order-detail.utils';
import { OrderDto } from './order.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 31,
    orderNumber: 'ORD-DETAIL31',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    paymentClaimStatus: 'NONE',
    inventoryStatus: 'RESERVED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, NY 10013',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 5,
        productName: 'USB-C Hub Adapter',
        productSku: 'ELEC-003',
        quantity: 1,
        unitPrice: 100,
        subtotal: 100,
        reservationStatus: 'RESERVED',
      },
    ],
    createdAt: '2026-12-13T10:00:00',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 88,
    paymentReference: 'PAY-88',
    orderId: 31,
    customerId: 10,
    amount: 118,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 118,
    paymentMethod: 'UPI',
    status: 'COMPLETED',
    gatewayTransactionId: 'GW-88',
    simulated: true,
    provider: 'SIMULATED',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: null,
    failureReason: null,
    createdAt: '2026-12-13T10:05:00',
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

describe('order-detail.utils', () => {
  it('validates strict positive safe integer order IDs before API dispatch', () => {
    expect(parseStrictOrderDetailId('31')).toBe(31);
    expect(parseStrictOrderDetailId(42)).toBe(42);
    expect(parseStrictOrderDetailId('0')).toBeNull();
    expect(parseStrictOrderDetailId('-4')).toBeNull();
    expect(parseStrictOrderDetailId('12.5')).toBeNull();
    expect(parseStrictOrderDetailId('007')).toBeNull();
    expect(parseStrictOrderDetailId('abc')).toBeNull();
    expect(parseStrictOrderDetailId('9007199254740992')).toBeNull();
  });

  it('enforces strict fail-closed cancellation eligibility across claims, payments, inventory, ownership, and local locks', () => {
    const eligibleOrder = makeOrder();
    expect(
      evaluateCancellationEligibility(eligibleOrder, { kind: 'not-found' }, 10).eligible,
    ).toBe(true);

    // Unavailable payment lookup fails closed
    const lookupUnavailable = evaluateCancellationEligibility(
      eligibleOrder,
      { kind: 'unavailable', message: '503', status: 503 },
      10,
    );
    expect(lookupUnavailable.eligible).toBe(false);
    expect(lookupUnavailable.requiresLookupRefresh).toBe(true);

    // Null claim or reconciliation status blocks
    expect(
      evaluateCancellationEligibility(
        makeOrder({ paymentClaimStatus: null }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ paymentClaimStatus: 'ACTIVE' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ paymentClaimStatus: 'UNKNOWN' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ paymentStatus: 'COMPLETED', orderStatus: 'CONFIRMED' }),
        { kind: 'found', payment: makePayment() },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        eligibleOrder,
        { kind: 'found', payment: makePayment({ status: 'REFUND_PENDING', refundedAmount: 20 }) },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ inventoryStatus: 'CONFIRMED' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ inventoryStatus: 'PARTIALLY_CONFIRMED' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ inventoryStatus: 'RELEASED' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ inventoryStatus: 'FAILED' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ inventoryStatus: 'PARTIALLY_RESERVED' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ inventoryStatus: 'PENDING' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ orderStatus: 'CONFIRMED', paymentStatus: 'PENDING' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        eligibleOrder,
        { kind: 'found', payment: makePayment({ status: 'FAILED', currency: 'EUR' }) },
        10,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(eligibleOrder, { kind: 'not-found' }, 10, {
        hasUnresolvedPaymentAttempt: true,
      }).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(eligibleOrder, { kind: 'not-found' }, 10, {
        hasUnresolvedCancellation: true,
      }).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(eligibleOrder, { kind: 'not-found' }, 999).eligible,
    ).toBe(false);

    expect(
      evaluateCancellationEligibility(
        makeOrder({ orderStatus: 'SHIPPED' }),
        { kind: 'not-found' },
        10,
      ).eligible,
    ).toBe(false);
  });

  it('distinguishes attempted vs settled amounts, keeps transaction timestamps honest, and blocks payment continuation on unresolved cancellation', () => {
    const failedPay = evaluateOrderDetailPayment(
      makeOrder({ orderStatus: 'FAILED', paymentStatus: 'FAILED', paymentClaimStatus: 'FAILED' }),
      { kind: 'found', payment: makePayment({ status: 'FAILED', failureReason: 'Declined' }) },
      10,
    );
    expect(failedPay.attemptedAmountLabel).toBe('Attempted Payment Amount');
    expect(failedPay.settledAmount).toBe(0);
    expect(failedPay.settledAmountText).toContain('$0.00');
    expect(failedPay.canViewReceipt).toBe(false);

    const unknownPay = evaluateOrderDetailPayment(
      makeOrder({ paymentClaimStatus: 'UNKNOWN' }),
      { kind: 'found', payment: makePayment({ status: 'UNKNOWN' }) },
      10,
    );
    expect(unknownPay.settledAmount).toBeNull();
    expect(unknownPay.settledAmountText).toBe('Outcome unconfirmed');
    expect(unknownPay.canCheckPaymentStatus).toBe(true);
    expect(unknownPay.canContinuePayment).toBe(false);

    const syncPending = evaluateOrderDetailPayment(
      makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'COMPLETED',
      }),
      { kind: 'found', payment: makePayment({ status: 'COMPLETED', transactionDate: null }) },
      10,
    );
    expect(syncPending.kind).toBe('sync-pending');
    expect(syncPending.attemptedAmountLabel).toBeNull();
    expect(syncPending.attemptedAmount).toBeNull();
    expect(syncPending.settledAmount).toBe(118);
    expect(syncPending.transactionTimestamp).toBe('2026-12-13T10:05:00');
    expect(syncPending.transactionTimestamp).not.toBe('2026-12-13T10:00:00');
    expect(syncPending.canViewReceipt).toBe(true);

    const settledPay = evaluateOrderDetailPayment(
      makeOrder({
        orderStatus: 'CONFIRMED',
        paymentStatus: 'COMPLETED',
        paymentClaimStatus: 'COMPLETED',
        inventoryStatus: 'CONFIRMED',
      }),
      { kind: 'found', payment: makePayment({ status: 'COMPLETED' }) },
      10,
    );
    expect(settledPay.kind).toBe('settled');
    expect(settledPay.attemptedAmountLabel).toBeNull();
    expect(settledPay.settledAmount).toBe(118);

    const pausedByCancel = evaluateOrderDetailPayment(
      makeOrder(),
      { kind: 'not-found' } satisfies PaymentLookupOutcome,
      10,
      { hasUnresolvedCancellation: true },
    );
    expect(pausedByCancel.canContinuePayment).toBe(false);
    expect(pausedByCancel.actionNotice).toContain('paused');
  });
});
