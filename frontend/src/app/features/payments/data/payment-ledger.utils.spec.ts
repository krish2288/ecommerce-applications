import { OrderDto } from '../../orders/data/order.model';
import { PaymentDto, PaymentRefundDto } from './payment.model';
import {
  buildPaymentMonetarySummary,
  describeLinkedOrderPayment,
  describePaymentLedgerStatus,
  describePaymentSyncStatus,
  isValidCustomerPaymentRecord,
  isValidRefundRecordWithContext,
  isValidTransactionRecord,
  mapPaymentToHistoryCard,
  parseStrictPaymentId,
  reconcilePaymentRefunds,
  resolvePaymentHistorySecondaryAction,
  toNonNegativeCentsHalfUp,
} from './payment-ledger.utils';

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
    transactions: [
      {
        id: 1,
        transactionReference: 'TXN-AAA111',
        gatewayTransactionId: 'SIM-GW-1',
        transactionType: 'CHARGE',
        attemptNumber: 1,
        amount: 118,
        currency: 'USD',
        paymentMethod: 'CARD',
        status: 'SUCCEEDED',
        simulated: true,
        failureReason: null,
        createdAt: '2026-12-13T12:05:00Z',
      },
    ],
    refunds: [],
    ...overrides,
  };
}

describe('payment-ledger.utils', () => {
  it('strictly parses positive safe integer payment IDs', () => {
    expect(parseStrictPaymentId(1)).toBe(1);
    expect(parseStrictPaymentId('42')).toBe(42);
    expect(parseStrictPaymentId(' 7 ')).toBe(7);
    expect(parseStrictPaymentId('0')).toBeNull();
    expect(parseStrictPaymentId('-3')).toBeNull();
    expect(parseStrictPaymentId('42abc')).toBeNull();
    expect(parseStrictPaymentId(1.5)).toBeNull();
    expect(parseStrictPaymentId(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(parseStrictPaymentId(null)).toBeNull();
  });

  it('validates non-negative monetary cents and rejects invalid values', () => {
    expect(toNonNegativeCentsHalfUp(0)).toBe(0);
    expect(toNonNegativeCentsHalfUp(19.99)).toBe(1999);
    expect(toNonNegativeCentsHalfUp(12.345)).toBe(1235);
    expect(toNonNegativeCentsHalfUp(-0.01)).toBeNull();
    expect(toNonNegativeCentsHalfUp(Number.NaN)).toBeNull();
  });

  it('enforces customer ownership, USD currency, and exact balance invariants', () => {
    expect(isValidCustomerPaymentRecord(makePayment(), 10)).toBe(true);
    expect(isValidCustomerPaymentRecord(makePayment(), 11)).toBe(false);
    expect(isValidCustomerPaymentRecord(makePayment({ currency: 'EUR' }), 10)).toBe(false);
    expect(
      isValidCustomerPaymentRecord(
        makePayment({ amount: 100, refundedAmount: 30, refundableBalance: 60 }),
        10,
      ),
    ).toBe(false);
    expect(
      isValidCustomerPaymentRecord(
        makePayment({ amount: 100, refundedAmount: 120, refundableBalance: 0 }),
        10,
      ),
    ).toBe(false);
    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          transactions: [
            {
              id: 1,
              transactionReference: 'TXN-BAD',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 1,
              amount: 118,
              currency: 'EUR',
              paymentMethod: 'CARD',
              status: 'SUCCEEDED',
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
          ],
        }),
        10,
      ),
    ).toBe(false);
    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          refunds: [
            {
              id: 7,
              refundReference: 'RFND-BAD',
              paymentId: 999,
              orderId: 91,
              amount: 20,
              currency: 'USD',
              status: 'COMPLETED',
              reason: 'Damaged item',
              gatewayRefundId: null,
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
          ],
        }),
        10,
      ),
    ).toBe(false);

    // Duplicate transaction IDs/references & unsupported statuses rejected
    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          transactions: [
            {
              id: 1,
              transactionReference: 'TXN-DUP',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 1,
              amount: 118,
              currency: 'USD',
              paymentMethod: 'CARD',
              status: 'FAILED',
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
            {
              id: 2,
              transactionReference: 'TXN-DUP',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 2,
              amount: 118,
              currency: 'USD',
              paymentMethod: 'CARD',
              status: 'SUCCEEDED',
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
          ],
        }),
        10,
      ),
    ).toBe(false);

    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          transactions: [
            {
              id: 1,
              transactionReference: 'TXN-BAD-ST',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 1,
              amount: 118,
              currency: 'USD',
              paymentMethod: 'CARD',
              status: 'MYSTERY_STATUS',
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
          ],
        }),
        10,
      ),
    ).toBe(false);

    // Completed refund sum mismatch vs payment.refundedAmount rejected
    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          status: 'PARTIALLY_REFUNDED',
          amount: 118,
          refundedAmount: 40,
          refundableBalance: 78,
          refunds: [
            {
              id: 7,
              refundReference: 'RFND-MISMATCH',
              paymentId: 50,
              orderId: 91,
              amount: 25,
              currency: 'USD',
              status: 'COMPLETED',
              reason: 'Partial item return',
              gatewayRefundId: null,
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
          ],
        }),
        10,
      ),
    ).toBe(false);

    // V2->V3 legacy payment compatibility with empty transactions & null gatewayTransactionId
    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          gatewayTransactionId: null,
          transactionDate: null,
          transactions: [],
          refunds: [],
        }),
        10,
      ),
    ).toBe(true);
  });

  it('distinguishes all 10 payment statuses and monetary labels without false settlement claims', () => {
    expect(describePaymentLedgerStatus(makePayment({ status: 'COMPLETED' })).label).toBe('Settled');
    expect(describePaymentLedgerStatus(makePayment({ status: 'INITIATED' })).label).toBe('Attempted');
    expect(
      describePaymentLedgerStatus(
        makePayment({
          status: 'INITIATED',
          eventDispatchStatus: 'NOT_REQUIRED',
          failureReason: 'Order was cancelled before payment processing began',
          transactions: [
            {
              id: 2,
              transactionReference: 'TXN-FAIL',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 1,
              amount: 118,
              currency: 'USD',
              paymentMethod: 'CARD',
              status: 'FAILED',
              simulated: true,
              failureReason: 'Order cancelled',
              createdAt: null,
            },
          ],
        }),
      ).label,
    ).toBe('Attempted — closed');
    expect(describePaymentLedgerStatus(makePayment({ status: 'PENDING' })).label).toBe('Pending');
    expect(describePaymentLedgerStatus(makePayment({ status: 'PROCESSING' })).label).toBe('Processing');
    expect(describePaymentLedgerStatus(makePayment({ status: 'FAILED' })).label).toBe(
      'Failed — not settled',
    );
    expect(describePaymentLedgerStatus(makePayment({ status: 'UNKNOWN' })).label).toBe(
      'Outcome unconfirmed',
    );
    expect(describePaymentLedgerStatus(makePayment({ status: 'PARTIALLY_REFUNDED' })).label).toBe(
      'Partially refunded',
    );
    expect(describePaymentLedgerStatus(makePayment({ status: 'REFUNDED' })).label).toBe(
      'Fully refunded',
    );
    expect(describePaymentLedgerStatus(makePayment({ status: 'REFUND_PENDING' })).label).toBe(
      'Refund pending',
    );
    expect(describePaymentLedgerStatus(makePayment({ status: 'REFUND_FAILED' })).label).toBe(
      'Refund failed',
    );
    expect(describePaymentLedgerStatus(makePayment({ status: 'MYSTERY' })).label).toBe(
      'Status unrecognized',
    );

    const failedMonetary = buildPaymentMonetarySummary(makePayment({ status: 'FAILED' }));
    expect(failedMonetary.amountLabel).toBe('Attempted Payment Amount');
    expect(failedMonetary.settledAmount).toBe(0);
    expect(failedMonetary.settledAmountText).toContain('Not settled');

    const unknownMonetary = buildPaymentMonetarySummary(makePayment({ status: 'UNKNOWN' }));
    expect(unknownMonetary.settledAmount).toBeNull();
    expect(unknownMonetary.settledAmountText).toBe('Outcome unconfirmed');

    const partialRefundMonetary = buildPaymentMonetarySummary(
      makePayment({
        status: 'PARTIALLY_REFUNDED',
        amount: 100,
        refundedAmount: 25,
        refundableBalance: 75,
      }),
    );
    expect(partialRefundMonetary.amountLabel).toBe('Original Payment Amount');
    expect(partialRefundMonetary.refundedAmount).toBe(25);
    expect(partialRefundMonetary.refundableBalance).toBe(75);
    expect(partialRefundMonetary.hasRefundActivity).toBe(true);
    expect(partialRefundMonetary.isMonetaryConsistent).toBe(true);
  });

  it('gates secondary navigation links, reports Event dispatched (not Order synced), reconciles refunds, and distinguishes coarse order flags', () => {
    const completedAction = resolvePaymentHistorySecondaryAction(makePayment({ status: 'COMPLETED' }), 10);
    expect(completedAction?.kind).toBe('view-receipt');
    expect(completedAction?.label).toBe('Order Confirmation');
    expect(
      resolvePaymentHistorySecondaryAction(
        makePayment({
          status: 'PARTIALLY_REFUNDED',
          amount: 100,
          refundedAmount: 40,
          refundableBalance: 60,
        }),
        10,
      )?.kind,
    ).toBe('view-receipt');
    expect(resolvePaymentHistorySecondaryAction(makePayment({ status: 'UNKNOWN' }), 10)?.kind).toBe(
      'check-status',
    );
    expect(resolvePaymentHistorySecondaryAction(makePayment({ status: 'FAILED' }), 10)).toBeNull();
    expect(resolvePaymentHistorySecondaryAction(makePayment({ status: 'COMPLETED' }), 999)).toBeNull();

    expect(describePaymentSyncStatus(makePayment({ status: 'COMPLETED', eventDispatchStatus: 'SENT' }))?.label).toBe(
      'Event dispatched',
    );
    expect(describePaymentSyncStatus(makePayment({ status: 'COMPLETED', eventDispatchStatus: 'PENDING' }))?.label).toBe(
      'Event dispatch pending',
    );
    expect(describePaymentSyncStatus(makePayment({ status: 'FAILED', eventDispatchStatus: 'FAILED' }))).toBeNull();

    const refund: PaymentRefundDto = {
      id: 7,
      refundReference: 'RFND-1',
      paymentId: 50,
      orderId: 91,
      amount: 40,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Return',
      gatewayRefundId: null,
      simulated: true,
      failureReason: null,
      createdAt: null,
    };
    const partialPayment = makePayment({
      status: 'PARTIALLY_REFUNDED',
      amount: 118,
      refundedAmount: 40,
      refundableBalance: 78,
      refunds: [refund],
    });
    expect(reconcilePaymentRefunds(partialPayment, [refund], false).refundAmountsVerified).toBe(true);
    expect(
      reconcilePaymentRefunds(partialPayment, [{ ...refund, amount: 25 }], false).status,
    ).toBe('contradictory');
    expect(reconcilePaymentRefunds(partialPayment, null, true).refundAmountsVerified).toBe(false);

    const linkedOrder = {
      id: 91,
      orderNumber: 'ORD-91',
      customerId: 10,
      orderStatus: 'DELIVERED',
      paymentStatus: 'REFUNDED',
      inventoryStatus: 'CONFIRMED',
      paymentClaimStatus: 'COMPLETED',
      reconciliationStatus: 'NONE',
      totalAmount: 100,
      shippingAmount: 0,
      taxAmount: 18,
      finalAmount: 118,
      shippingAddress: '120 Nordic Way',
      failureReason: null,
      createdAt: null,
      items: [],
    } satisfies OrderDto;
    const coarseInfo = describeLinkedOrderPayment(linkedOrder, partialPayment);
    expect(coarseInfo.badge.label).toBe('Order flag: Refunded (partial)');
    expect(coarseInfo.coarseRefundNote).toContain('coarse Refunded flag');

    const card = mapPaymentToHistoryCard(makePayment({ transactionDate: null }), 10);
    expect(card.transactionTimestampLabel).toBe('Record created');
  });

  it('rejects over-precision (>2 decimal) backend payment and refund ledger values without silent rounding', () => {
    expect(isValidCustomerPaymentRecord(makePayment({ amount: 118.005 }), 10)).toBe(false);
    expect(
      isValidCustomerPaymentRecord(
        makePayment({ refundedAmount: 10.129, refundableBalance: 107.871 }),
        10,
      ),
    ).toBe(false);
    expect(
      isValidCustomerPaymentRecord(
        makePayment({
          transactions: [
            {
              id: 1,
              transactionReference: 'TXN-OVERPREC',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 1,
              amount: 118.005,
              currency: 'USD',
              paymentMethod: 'CARD',
              status: 'SUCCEEDED',
              simulated: true,
              failureReason: null,
              createdAt: '2026-12-13T12:05:00Z',
            },
          ],
        }),
        10,
      ),
    ).toBe(false);
    const overPrecisionRefund = {
      id: 9,
      refundReference: 'RFND-OVERPREC',
      paymentId: 50,
      orderId: 91,
      gatewayRefundId: null,
      amount: 10.999,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Customer request',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T10:00:00Z',
    } satisfies PaymentRefundDto;
    const summary = buildPaymentMonetarySummary(makePayment({ amount: 10.999 }));
    expect(summary.isMonetaryConsistent).toBe(false);
    expect(
      reconcilePaymentRefunds(
        makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 11, refundableBalance: 107 }),
        [overPrecisionRefund],
        false,
      ).refundAmountsVerified,
    ).toBe(false);
  });

  it('distinguishes strict customer enum matching from normalized admin enum matching in shared ledger validators', () => {
    const lowerRefund = {
      id: 11,
      refundReference: 'RFND-LOWER',
      paymentId: 50,
      orderId: 91,
      gatewayRefundId: null,
      amount: 15,
      currency: 'usd',
      status: 'completed',
      reason: 'Customer adjustment',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T10:00:00Z',
    };
    expect(
      isValidRefundRecordWithContext(lowerRefund, {
        expectedPaymentId: 50,
        expectedOrderId: 91,
        expectedCurrency: 'USD',
        normalizeStatus: false,
      }),
    ).toBe(false);
    expect(
      isValidRefundRecordWithContext(lowerRefund, {
        expectedPaymentId: 50,
        expectedOrderId: 91,
        expectedCurrency: 'USD',
        normalizeStatus: true,
      }),
    ).toBe(true);

    const lowerTx = {
      id: 21,
      transactionReference: 'TX-LOWER',
      gatewayTransactionId: null,
      transactionType: 'charge',
      attemptNumber: 1,
      amount: 15,
      currency: 'usd',
      paymentMethod: 'card',
      status: 'succeeded',
      simulated: true,
      failureReason: null,
      createdAt: null,
    };
    expect(isValidTransactionRecord(lowerTx, 'USD', { normalizeEnums: false })).toBe(false);
    expect(isValidTransactionRecord(lowerTx, 'USD', { normalizeEnums: true })).toBe(true);
  });
});
