import { PaymentDto } from '../../payments/data/payment.model';
import {
  evaluateOrderConfirmation,
  parseStrictConfirmationOrderId,
} from './order-confirmation.utils';
import { OrderDto } from './order.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-091',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, NY 10013',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 1,
        productName: 'Wireless Bluetooth Headphones',
        productSku: 'ELEC-001',
        quantity: 1,
        unitPrice: 100,
        subtotal: 100,
        reservationStatus: 'CONFIRMED',
      },
    ],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-12345678',
    orderId: 91,
    customerId: 10,
    amount: 118,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 118,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-GW-1',
    simulated: true,
    provider: 'SIMULATED_GATEWAY',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: '2026-12-13T12:05:00Z',
    failureReason: null,
    createdAt: '2026-12-13T12:04:00Z',
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

describe('order-confirmation.utils', () => {
  it('strictly validates route orderId parameters', () => {
    expect(parseStrictConfirmationOrderId('91')).toBe(91);
    expect(parseStrictConfirmationOrderId('0')).toBeNull();
    expect(parseStrictConfirmationOrderId('-3')).toBeNull();
    expect(parseStrictConfirmationOrderId('1.5')).toBeNull();
    expect(parseStrictConfirmationOrderId('abc')).toBeNull();
    expect(parseStrictConfirmationOrderId('9007199254740993')).toBeNull();
  });

  it('classifies fully synchronized V3 payment and order as confirmed', () => {
    const res = evaluateOrderConfirmation(
      makeOrder(),
      { kind: 'found', payment: makePayment() },
      10,
    );
    expect(res.kind).toBe('confirmed');
    expect(res.isFinalConfirmedReceipt).toBe(true);
    expect(res.markConfirmationComplete).toBe(true);
    expect(res.receiptPermitted).toBe(true);
    expect(res.printPermitted).toBe(true);
    expect(res.shouldPoll).toBe(false);
    expect(res.headline).toBe('Thank you for your order.');
  });

  it('classifies COMPLETED payment with pending order, RESERVED, or PARTIALLY_CONFIRMED stock as sync-pending', () => {
    const pendingOrder = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'COMPLETED',
        inventoryStatus: 'RESERVED',
      }),
      { kind: 'found', payment: makePayment({ eventDispatchStatus: 'PENDING' }) },
      10,
    );
    expect(pendingOrder.kind).toBe('sync-pending');
    expect(pendingOrder.isFinalConfirmedReceipt).toBe(false);
    expect(pendingOrder.markConfirmationComplete).toBe(false);
    expect(pendingOrder.shouldPoll).toBe(true);

    const partialStock = evaluateOrderConfirmation(
      makeOrder({ inventoryStatus: 'PARTIALLY_CONFIRMED' }),
      { kind: 'found', payment: makePayment() },
      10,
    );
    expect(partialStock.kind).toBe('sync-pending');
    expect(partialStock.markConfirmationComplete).toBe(false);
  });

  it('supports V2->V3 legacy historical paid records without marking incomplete stock as confirmed error', () => {
    const legacy = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'DELIVERED',
        paymentStatus: 'COMPLETED',
        paymentClaimStatus: 'NONE',
        inventoryStatus: 'RESERVED',
        reconciliationStatus: 'NONE',
      }),
      { kind: 'found', payment: makePayment() },
      10,
    );
    expect(legacy.kind).toBe('historical-completed');
    expect(legacy.receiptPermitted).toBe(true);
    expect(legacy.markConfirmationComplete).toBe(false);
  });

  it('enforces reconciliation-required for inconsistent ownership, orderId, amount, currency, missing claim, and paid+cancelled anomalies', () => {
    expect(
      evaluateOrderConfirmation(makeOrder(), { kind: 'found', payment: makePayment() }, 999).kind,
    ).toBe('reconciliation-required');

    expect(
      evaluateOrderConfirmation(makeOrder(), { kind: 'found', payment: makePayment({ customerId: 99 }) }, 10).kind,
    ).toBe('reconciliation-required');

    expect(
      evaluateOrderConfirmation(makeOrder(), { kind: 'found', payment: makePayment({ orderId: 999 }) }, 10).kind,
    ).toBe('reconciliation-required');

    expect(
      evaluateOrderConfirmation(makeOrder(), { kind: 'found', payment: makePayment({ amount: 50 }) }, 10).kind,
    ).toBe('reconciliation-required');

    expect(
      evaluateOrderConfirmation(makeOrder(), { kind: 'found', payment: makePayment({ currency: 'EUR' }) }, 10).kind,
    ).toBe('reconciliation-required');

    expect(
      evaluateOrderConfirmation(
        makeOrder({ currency: 'USD' }),
        { kind: 'found', payment: makePayment({ currency: 'INR' }) },
        10,
      ).kind,
    ).toBe('reconciliation-required');

    const settledInr = evaluateOrderConfirmation(
      makeOrder({ currency: 'INR' }),
      { kind: 'found', payment: makePayment({ currency: 'INR' }) },
      10,
    );
    expect(settledInr.kind).toBe('confirmed');
    expect(settledInr.monetary.currency).toBe('INR');

    expect(
      evaluateOrderConfirmation(makeOrder({ paymentClaimStatus: undefined }), { kind: 'found', payment: makePayment() }, 10).kind,
    ).toBe('reconciliation-required');

    expect(
      evaluateOrderConfirmation(
        makeOrder({ reconciliationStatus: 'INVENTORY_RECONCILIATION_REQUIRED', inventoryStatus: 'PARTIALLY_CONFIRMED' }),
        { kind: 'found', payment: makePayment() },
        10,
      ).kind,
    ).toBe('reconciliation-required');

    const paidCancelled = evaluateOrderConfirmation(
      makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }),
      { kind: 'found', payment: makePayment() },
      10,
    );
    expect(paidCancelled.kind).toBe('reconciliation-required');
    expect(paidCancelled.printPermitted).toBe(false);
  });

  it('classifies unpaid, failed, cancelled, UNKNOWN, processing, refund, and unavailable states honestly', () => {
    const unpaid = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'NONE',
        inventoryStatus: 'RESERVED',
      }),
      { kind: 'not-found' },
      10,
    );
    expect(unpaid.kind).toBe('unpaid');
    expect(unpaid.receiptPermitted).toBe(false);

    const cancelled = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'CANCELLED',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'NONE',
        inventoryStatus: 'RELEASED',
      }),
      { kind: 'not-found' },
      10,
    );
    expect(cancelled.kind).toBe('cancelled');
    expect(cancelled.receiptPermitted).toBe(false);

    const failed = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'FAILED',
        paymentStatus: 'FAILED',
        paymentClaimStatus: 'FAILED',
        inventoryStatus: 'RELEASED',
      }),
      { kind: 'found', payment: makePayment({ status: 'FAILED', eventDispatchStatus: 'SENT' }) },
      10,
    );
    expect(failed.kind).toBe('failed');
    expect(failed.receiptPermitted).toBe(false);
    expect(failed.printPermitted).toBe(false);

    const unknown = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'UNKNOWN',
        inventoryStatus: 'RESERVED',
      }),
      { kind: 'found', payment: makePayment({ status: 'UNKNOWN', eventDispatchStatus: 'NOT_REQUIRED' }) },
      10,
    );
    expect(unknown.kind).toBe('unknown-or-processing');
    expect(unknown.receiptPermitted).toBe(false);

    const processing = evaluateOrderConfirmation(
      makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'ACTIVE',
        inventoryStatus: 'RESERVED',
      }),
      { kind: 'found', payment: makePayment({ status: 'PROCESSING', eventDispatchStatus: 'PENDING' }) },
      10,
    );
    expect(processing.kind).toBe('unknown-or-processing');

    const partialRefund = evaluateOrderConfirmation(
      makeOrder(),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20,
          refundableBalance: 98,
          refunds: [
            {
              id: 1,
              refundReference: 'RFND-001',
              paymentId: 50,
              orderId: 91,
              amount: 20,
              currency: 'USD',
              status: 'COMPLETED',
              reason: 'Partial adjustment',
              gatewayRefundId: 'SIM-RFND-1',
              simulated: true,
              failureReason: null,
              createdAt: '2026-12-13T12:15:00Z',
            },
          ],
        }),
      },
      10,
    );
    expect(partialRefund.kind).toBe('refund-related');
    expect(partialRefund.isFinalConfirmedReceipt).toBe(false);
    expect(partialRefund.monetary.refundedAmount).toBe(20);

    const fullRefund = evaluateOrderConfirmation(
      makeOrder({ paymentStatus: 'REFUNDED' }),
      {
        kind: 'found',
        payment: makePayment({
          status: 'REFUNDED',
          refundedAmount: 118,
          refundableBalance: 0,
        }),
      },
      10,
    );
    expect(fullRefund.kind).toBe('refund-related');
    expect(fullRefund.markConfirmationComplete).toBe(false);
    expect(fullRefund.printPermitted).toBe(false);

    const contradictoryRefund = evaluateOrderConfirmation(
      makeOrder({ paymentStatus: 'REFUNDED' }),
      {
        kind: 'found',
        payment: makePayment({
          status: 'COMPLETED',
          refundedAmount: 0,
          refundableBalance: 118,
          refunds: [],
        }),
      },
      10,
    );
    expect(contradictoryRefund.kind).toBe('refund-related');
    expect(contradictoryRefund.printPermitted).toBe(false);

    const unavailable = evaluateOrderConfirmation(
      makeOrder(),
      { kind: 'unavailable', message: 'HTTP 503', status: 503 },
      10,
    );
    expect(unavailable.kind).toBe('payment-unavailable');
    expect(unavailable.receiptPermitted).toBe(false);
  });

  it('blocks adjusted receipt printing for pending, failed, duplicate, mismatched-parent, or contradictory refund records while permitting verified refunds', () => {
    const validCompletedRefund = {
      id: 1,
      refundReference: 'RFND-001',
      paymentId: 50,
      orderId: 91,
      amount: 20,
      currency: 'USD',
      status: 'COMPLETED' as const,
      reason: 'Partial adjustment',
      gatewayRefundId: 'SIM-RFND-1',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-13T12:15:00Z',
    };

    const verifiedPartial = evaluateOrderConfirmation(
      makeOrder(),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20,
          refundableBalance: 98,
          refunds: [validCompletedRefund],
        }),
      },
      10,
      { status: 'verified', refunds: [validCompletedRefund], refundAmountsVerified: true, notice: null },
    );
    expect(verifiedPartial.printPermitted).toBe(true);

    const unavailableSync = evaluateOrderConfirmation(
      makeOrder(),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20,
          refundableBalance: 98,
          refunds: [validCompletedRefund],
        }),
      },
      10,
      { status: 'unavailable', refunds: [validCompletedRefund], refundAmountsVerified: false, notice: '503' },
    );
    expect(unavailableSync.printPermitted).toBe(false);

    const pendingRow = evaluateOrderConfirmation(
      makeOrder(),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20,
          refundableBalance: 98,
          refunds: [
            validCompletedRefund,
            { ...validCompletedRefund, id: 2, refundReference: 'RFND-002', status: 'PENDING' },
          ],
        }),
      },
      10,
    );
    expect(pendingRow.printPermitted).toBe(false);

    const failedRow = evaluateOrderConfirmation(
      makeOrder(),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20,
          refundableBalance: 98,
          refunds: [
            validCompletedRefund,
            { ...validCompletedRefund, id: 3, refundReference: 'RFND-003', status: 'FAILED' },
          ],
        }),
      },
      10,
    );
    expect(failedRow.printPermitted).toBe(false);

    const wrongParent = evaluateOrderConfirmation(
      makeOrder(),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20,
          refundableBalance: 98,
          refunds: [{ ...validCompletedRefund, paymentId: 999 }],
        }),
      },
      10,
    );
    expect(wrongParent.printPermitted).toBe(false);

    const zeroRefundOnRefundedStatus = evaluateOrderConfirmation(
      makeOrder({ paymentStatus: 'REFUNDED' }),
      {
        kind: 'found',
        payment: makePayment({
          status: 'REFUNDED',
          refundedAmount: 0,
          refundableBalance: 118,
          refunds: [],
        }),
      },
      10,
    );
    expect(zeroRefundOnRefundedStatus.printPermitted).toBe(false);

    const overPrecisionRefundBalance = evaluateOrderConfirmation(
      makeOrder({ paymentStatus: 'REFUNDED' }),
      {
        kind: 'found',
        payment: makePayment({
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 20.004,
          refundableBalance: 97.996,
          refunds: [{ ...validCompletedRefund, amount: 20.004 }],
        }),
      },
      10,
    );
    expect(overPrecisionRefundBalance.printPermitted).toBe(false);
  });
});
