import { AuthoritativeOrderView } from '../../checkout/data/order-submission.model';
import { OrderDto } from '../../orders/data/order.model';
import {
  deriveCombinedPaymentGateState,
  isPaymentAndOrderFullySynchronized,
} from './payment-status.utils';
import { isAbandonedPreClaimPayment, PaymentDto } from './payment.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-091',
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
    shippingAddress: '420 Mercer Street, NY',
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

function makeView(
  orderOverrides: Partial<OrderDto> = {},
  viewOverrides: Partial<AuthoritativeOrderView> = {},
): AuthoritativeOrderView {
  const order = makeOrder(orderOverrides);
  return {
    order,
    comparison: null,
    comparisonMissing: false,
    baselineReviewConfirmed: true,
    paymentEligibility: { eligible: true, blockingReason: null },
    amountChangeAcknowledged: false,
    pollingOutcome: 'terminal',
    reservationStatusMessage: null,
    ...viewOverrides,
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

describe('payment-status.utils', () => {
  it('allows eligible reserved PENDING order only when lookup confirms not-found and review checks pass', () => {
    const ready = deriveCombinedPaymentGateState(makeView(), { kind: 'not-found' }, 10);
    expect(ready.kind).toBe('eligible-ready');
    expect(ready.canInitiateInFuturePhase).toBe(true);

    const needsReview = deriveCombinedPaymentGateState(
      makeView(
        {},
        {
          comparisonMissing: true,
          baselineReviewConfirmed: false,
          paymentEligibility: {
            eligible: false,
            blockingReason: 'Review baseline missing',
          },
        },
      ),
      { kind: 'not-found' },
      10,
    );
    expect(needsReview.kind).toBe('requires-order-review');
    expect(needsReview.canInitiateInFuturePhase).toBe(false);

    const cancelled = deriveCombinedPaymentGateState(
      makeView(
        { orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' },
        {
          paymentEligibility: { eligible: false, blockingReason: 'Cancelled' },
        },
      ),
      { kind: 'not-found' },
      10,
    );
    expect(cancelled.kind).toBe('order-ineligible');
    expect(cancelled.canInitiateInFuturePhase).toBe(false);
  });

  it('blocks new payment across COMPLETED, UNKNOWN, PROCESSING, FAILED, REFUND, mismatch, unsupported status, and lookup outages', () => {
    const completedPendingSync = deriveCombinedPaymentGateState(
      makeView({ orderStatus: 'PENDING' }),
      { kind: 'found', payment: makePayment({ status: 'COMPLETED', eventDispatchStatus: 'FAILED' }) },
      10,
    );
    expect(completedPendingSync.kind).toBe('existing-completed');
    expect(completedPendingSync.message).toContain('synchronization is in progress');
    expect(completedPendingSync.canInitiateInFuturePhase).toBe(false);

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ status: 'UNKNOWN' }) },
        10,
      ).kind,
    ).toBe('existing-unknown');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ status: 'PROCESSING' }) },
        10,
      ).kind,
    ).toBe('existing-in-progress');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ status: 'FAILED', failureReason: 'Declined' }) },
        10,
      ).kind,
    ).toBe('existing-failed');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 50, refundableBalance: 68 }) },
        10,
      ).kind,
    ).toBe('existing-refund');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ amount: 99.0 }) },
        10,
      ).kind,
    ).toBe('inconsistent');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ currency: 'EUR' }) },
        10,
      ).kind,
    ).toBe('inconsistent');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'found', payment: makePayment({ status: 'FUTURE_STATUS' }) },
        10,
      ).kind,
    ).toBe('unsupported-status');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'unavailable', message: 'HTTP 503', status: 503 },
        10,
      ).kind,
    ).toBe('lookup-unavailable');

    expect(
      deriveCombinedPaymentGateState(
        makeView(),
        { kind: 'forbidden', message: 'Forbidden' },
        10,
      ).kind,
    ).toBe('forbidden');

    expect(
      deriveCombinedPaymentGateState(
        makeView({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }),
        {
          kind: 'found',
          payment: makePayment({
            status: 'INITIATED',
            eventDispatchStatus: 'NOT_REQUIRED',
            failureReason: 'Cannot acquire payment claim for a cancelled order',
          }),
        },
        10,
      ).kind,
    ).toBe('existing-abandoned');

    expect(
      deriveCombinedPaymentGateState(
        makeView({
          orderStatus: 'CONFIRMED',
          paymentStatus: 'COMPLETED',
          paymentClaimStatus: 'COMPLETED',
          inventoryStatus: 'PARTIALLY_CONFIRMED',
          reconciliationStatus: 'INVENTORY_RECONCILIATION_REQUIRED',
        }),
        { kind: 'found', payment: makePayment({ status: 'COMPLETED', eventDispatchStatus: 'SENT' }) },
        10,
      ).kind,
    ).toBe('existing-reconciliation-required');

    expect(
      deriveCombinedPaymentGateState(
        makeView({ paymentClaimStatus: 'ACTIVE' }),
        { kind: 'not-found' },
        10,
      ).kind,
    ).toBe('existing-in-progress');
  });

  it('requires full V3 ownership, amount, currency, claim, inventory, and reconciliation consistency for full sync', () => {
    const syncedOrder = makeOrder({
      orderStatus: 'CONFIRMED',
      paymentStatus: 'COMPLETED',
      paymentClaimStatus: 'COMPLETED',
      inventoryStatus: 'CONFIRMED',
      reconciliationStatus: 'NONE',
    });
    const syncedPay = makePayment({ status: 'COMPLETED', eventDispatchStatus: 'SENT' });

    expect(isPaymentAndOrderFullySynchronized(syncedOrder, syncedPay, 10)).toBe(true);
    expect(isPaymentAndOrderFullySynchronized(syncedOrder, makePayment({ customerId: 99 }), 10)).toBe(false);
    expect(isPaymentAndOrderFullySynchronized(syncedOrder, makePayment({ orderId: 999 }), 10)).toBe(false);
    expect(isPaymentAndOrderFullySynchronized(syncedOrder, makePayment({ amount: 50 }), 10)).toBe(false);
    expect(isPaymentAndOrderFullySynchronized(syncedOrder, makePayment({ currency: 'EUR' }), 10)).toBe(false);
    expect(
      isPaymentAndOrderFullySynchronized(
        makeOrder({
          orderStatus: 'CONFIRMED',
          paymentStatus: 'COMPLETED',
          paymentClaimStatus: 'NONE',
          inventoryStatus: 'CONFIRMED',
          reconciliationStatus: 'NONE',
        }),
        syncedPay,
        10,
      ),
    ).toBe(false);
    expect(
      isPaymentAndOrderFullySynchronized(
        makeOrder({
          orderStatus: 'CONFIRMED',
          paymentStatus: 'COMPLETED',
          paymentClaimStatus: 'COMPLETED',
          inventoryStatus: 'RESERVED',
          reconciliationStatus: 'NONE',
        }),
        syncedPay,
        10,
      ),
    ).toBe(false);
  });

  it('does not infer abandoned attempt from INITIATED or NOT_REQUIRED alone without closed order or failed pre-claim tx', () => {
    const ambiguousInitiated = makePayment({
      status: 'INITIATED',
      eventDispatchStatus: 'NOT_REQUIRED',
      failureReason: 'Transient failure',
      transactions: [],
    });
    expect(
      isAbandonedPreClaimPayment(ambiguousInitiated, {
        orderStatus: 'PENDING',
        paymentClaimStatus: 'ACTIVE',
      }),
    ).toBe(false);
    expect(
      isAbandonedPreClaimPayment(ambiguousInitiated, {
        orderStatus: 'PENDING',
        paymentClaimStatus: 'NONE',
      }),
    ).toBe(false);

    const closedOrderAbandoned = makePayment({
      status: 'INITIATED',
      eventDispatchStatus: 'NOT_REQUIRED',
      failureReason: 'Order cancelled before claim',
      transactions: [],
    });
    expect(
      isAbandonedPreClaimPayment(closedOrderAbandoned, {
        orderStatus: 'CANCELLED',
        paymentClaimStatus: 'NONE',
      }),
    ).toBe(true);
  });
});
