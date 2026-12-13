import { PaymentDto, PaymentLookupOutcome } from '../../payments/data/payment.model';
import { evaluateOrderLifecycle } from './order-tracking.utils';
import { OrderDto } from './order.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 42,
    orderNumber: 'ORD-TRACK42',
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
    shippingAddress: '420 Mercer Street, New York, NY 10013',
    failureReason: null,
    items: [],
    createdAt: '2026-12-13T10:00:00',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 7,
    paymentReference: 'PAY-REF-007',
    orderId: 42,
    customerId: 10,
    amount: 118,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 118,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'GW-7',
    simulated: true,
    provider: 'SIMULATED',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: '2026-12-13T10:02:00',
    failureReason: null,
    createdAt: '2026-12-13T10:01:00',
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

describe('order-tracking.utils', () => {
  it('evaluates every supported linear lifecycle stage without fabricating downstream timestamps', () => {
    const stages = [
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'SHIPPED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ] as const;

    stages.forEach((status, idx) => {
      const evaluation = evaluateOrderLifecycle(
        makeOrder({
          orderStatus: status,
          paymentStatus: status === 'PENDING' ? 'PENDING' : 'COMPLETED',
          paymentClaimStatus: status === 'PENDING' ? 'NONE' : 'COMPLETED',
          inventoryStatus: status === 'PENDING' ? 'RESERVED' : 'CONFIRMED',
        }),
        status === 'PENDING'
          ? ({ kind: 'not-found' } as const)
          : ({ kind: 'found', payment: makePayment() } as const),
      );

      expect(evaluation.supported).toBe(true);
      expect(evaluation.terminalBranch).toBeNull();
      expect(evaluation.steps.length).toBe(6);
      expect(evaluation.steps[0].timestamp).toBe('2026-12-13T10:00:00');
      for (let i = 1; i < evaluation.steps.length; i += 1) {
        expect(evaluation.steps[i].timestamp).toBeNull();
      }
      if (status === 'DELIVERED') {
        expect(evaluation.steps.every((s) => s.status === 'completed')).toBe(true);
        expect(evaluation.steps[5].note).toBe('Current authoritative order status');
      } else {
        expect(evaluation.steps[idx].status).toBe('current');
      }
      expect(evaluation.trackingDisclosure).toContain('Carrier tracking numbers');
    });
  });

  it('handles terminal CANCELLED, FAILED, and unknown enum values honestly without payment conflation', () => {
    const cancelled = evaluateOrderLifecycle(
      makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }),
      { kind: 'not-found' },
    );
    expect(cancelled.supported).toBe(true);
    expect(cancelled.isTerminal).toBe(true);
    expect(cancelled.terminalBranch?.kind).toBe('cancelled');
    expect(cancelled.steps[0].status).toBe('completed');
    expect(cancelled.steps[1].status).toBe('cancelled');

    const failedInventory = evaluateOrderLifecycle(
      makeOrder({
        orderStatus: 'FAILED',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'NONE',
        inventoryStatus: 'FAILED',
        failureReason: 'Stock allocation unavailable',
      }),
      { kind: 'not-found' },
    );
    expect(failedInventory.terminalBranch?.kind).toBe('failed');
    expect(failedInventory.terminalBranch?.title).toBe('Order failed');
    expect(failedInventory.paymentDistinctNote).toContain('no payment charge failure');

    const unrecognized = evaluateOrderLifecycle(
      makeOrder({ orderStatus: 'CUSTOM_UNKNOWN_STAGE' }),
      { kind: 'not-found' },
    );
    expect(unrecognized.supported).toBe(false);
    expect(unrecognized.terminalBranch?.kind).toBe('unrecognized');
    expect(unrecognized.steps.every((s) => s.status === 'unverified')).toBe(true);
  });

  it('surfaces distinct notes when order lifecycle and payment sync diverge', () => {
    const syncPending = evaluateOrderLifecycle(
      makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'COMPLETED',
      }),
      { kind: 'found', payment: makePayment() } satisfies PaymentLookupOutcome,
    );
    expect(syncPending.steps[0].note).toContain('awaiting order confirmation sync');
    expect(syncPending.paymentDistinctNote).toContain('Payment is recorded on Payment Service');

    const confirmedWithoutPayment = evaluateOrderLifecycle(
      makeOrder({
        orderStatus: 'CONFIRMED',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'NONE',
      }),
      { kind: 'not-found' },
    );
    expect(confirmedWithoutPayment.paymentDistinctNote).toContain(
      'does not by itself verify a synchronized Payment Service settlement',
    );
  });
});
