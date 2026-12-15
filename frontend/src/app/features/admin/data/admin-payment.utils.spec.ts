import {
  buildAdminPaymentMonetarySummary,
  computeAdminRefundTotalsBreakdown,
  evaluateAdminPaymentOrderLink,
  evaluateAdminRefundEligibility,
  isStructurallyValidAdminPayment,
  parseAdminPaymentQueryParams,
  parseExactRefundAmountInputCents,
  reconcileAdminPaymentRefunds,
  resolveAdminOperationalAttention,
  serializeAdminPaymentQueryParams,
  validateAdminPaymentPage,
  validateAdminPaymentStats,
  validateRefundReasonInput,
  verifyAdminTransactionLedger,
} from './admin-payment.utils';
import {
  buildPaymentMonetarySummary,
  reconcilePaymentRefunds,
} from '../../payments/data/payment-ledger.utils';
import { OrderDto } from '../../orders/data/order.model';
import {
  PAYMENT_RECORD_STATUS_VALUES,
  PaymentDto,
  PaymentRefundDto,
} from '../../payments/data/payment.model';

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 101,
    paymentReference: 'PAY-AAA111',
    orderId: 501,
    customerId: 12,
    amount: 215.33,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 215.33,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-GW-101',
    simulated: true,
    provider: 'SIMULATED_GATEWAY',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: '2026-12-14T10:00:00Z',
    failureReason: null,
    createdAt: '2026-12-14T09:59:00Z',
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 501,
    orderNumber: 'ORD-0501',
    customerId: 12,
    totalAmount: 182.48,
    taxAmount: 32.85,
    shippingAmount: 0,
    finalAmount: 215.33,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '10 Harbor View',
    failureReason: null,
    items: [],
    createdAt: '2026-12-14T09:55:00Z',
    ...overrides,
  };
}

describe('admin-payment.utils', () => {
  it('normalizes payment query parameters cleanly and drops unsupported fields', () => {
    const bareStatus = parseAdminPaymentQueryParams({ status: 'unknown', extra: '1' });
    expect(bareStatus.needsNormalization).toBe(true);
    expect(bareStatus.query).toEqual({
      mode: 'status',
      status: 'UNKNOWN',
      q: '',
      page: 0,
      size: 20,
    });

    const invalidId = parseAdminPaymentQueryParams({
      mode: 'order-id',
      q: 'abc',
      page: '-2',
      size: '999',
    });
    expect(invalidId.needsNormalization).toBe(true);
    expect(invalidId.query).toEqual({
      mode: 'all',
      status: null,
      q: '',
      page: 0,
      size: 20,
    });

    const validCust = parseAdminPaymentQueryParams({
      mode: 'customer-id',
      q: '42',
      page: '1',
      size: '50',
    });
    expect(validCust.needsNormalization).toBe(false);
    expect(serializeAdminPaymentQueryParams(validCust.query)).toEqual({
      mode: 'customer-id',
      q: '42',
      page: 1,
      size: 50,
    });
  });

  it('validates statistics and derives unbucketed counts only when consistent', () => {
    const consistent = validateAdminPaymentStats({
      totalPayments: 12,
      successfulPayments: 5,
      failedPayments: 2,
      pendingPayments: 1,
      refundedPayments: 2,
    });
    expect(consistent).toEqual({
      totalPayments: 12,
      successfulPayments: 5,
      failedPayments: 2,
      pendingPayments: 1,
      refundedPayments: 2,
      unbucketedPaymentsCount: 2,
      isBucketTotalConsistent: true,
    });

    const inconsistent = validateAdminPaymentStats({
      totalPayments: 4,
      successfulPayments: 3,
      failedPayments: 2,
      pendingPayments: 0,
      refundedPayments: 0,
    });
    expect(inconsistent?.isBucketTotalConsistent).toBe(false);
    expect(inconsistent?.unbucketedPaymentsCount).toBeNull();

    expect(validateAdminPaymentStats({ totalPayments: -1 })).toBeNull();
  });

  it('rejects duplicate payment IDs/references in paginated responses and separates refund statuses', () => {
    const p1 = makePayment({ id: 1, paymentReference: 'PAY-1' });
    const p2DupRef = makePayment({ id: 2, paymentReference: 'PAY-1' });
    expect(
      validateAdminPaymentPage({
        content: [p1, p2DupRef],
        number: 0,
        size: 20,
        totalElements: 2,
        totalPages: 1,
        first: true,
        last: true,
        empty: false,
      }),
    ).toBe(false);

    const refunds: PaymentRefundDto[] = [
      {
        id: 1,
        refundReference: 'RFND-1',
        paymentId: 101,
        orderId: 501,
        amount: 47.49,
        currency: 'USD',
        status: 'COMPLETED',
        reason: 'Partial adjustment',
        gatewayRefundId: 'GW-R1',
        simulated: true,
        failureReason: null,
        createdAt: '2026-12-14T11:00:00Z',
      },
      {
        id: 2,
        refundReference: 'RFND-2',
        paymentId: 101,
        orderId: 501,
        amount: 10.0,
        currency: 'USD',
        status: 'PENDING',
        reason: 'Pending review',
        gatewayRefundId: null,
        simulated: true,
        failureReason: null,
        createdAt: '2026-12-14T11:05:00Z',
      },
      {
        id: 3,
        refundReference: 'RFND-3',
        paymentId: 101,
        orderId: 501,
        amount: 25.0,
        currency: 'USD',
        status: 'FAILED',
        reason: 'Failed attempt',
        gatewayRefundId: null,
        simulated: true,
        failureReason: 'Simulated decline',
        createdAt: '2026-12-14T11:10:00Z',
      },
    ];

    const breakdown = computeAdminRefundTotalsBreakdown(refunds, {
      expectedPaymentId: 101,
      expectedOrderId: 501,
      expectedCurrency: 'USD',
    });
    expect(breakdown.isValid).toBe(true);
    expect(breakdown.completedCents).toBe(4749);
    expect(breakdown.pendingCents).toBe(1000);
    expect(breakdown.failedCents).toBe(2500);
    expect(breakdown.completedCount).toBe(1);
    expect(breakdown.pendingCount).toBe(1);
    expect(breakdown.failedCount).toBe(1);
  });

  it('presents status-aware refundable balance safely across all 10 verified payment statuses', () => {
    const cases: Array<{
      status: PaymentDto['status'];
      refundedAmount?: number;
      refundableBalance?: number;
      expectAvailableBalance: boolean;
      expectText: RegExp;
    }> = [
      { status: 'INITIATED', refundableBalance: 215.33, expectAvailableBalance: false, expectText: /not settled/i },
      { status: 'PENDING', refundableBalance: 215.33, expectAvailableBalance: false, expectText: /refund.*unavailable/i },
      { status: 'PROCESSING', refundableBalance: 215.33, expectAvailableBalance: false, expectText: /refund.*unavailable/i },
      { status: 'FAILED', refundableBalance: 215.33, expectAvailableBalance: false, expectText: /not refundable/i },
      { status: 'UNKNOWN', refundableBalance: 215.33, expectAvailableBalance: false, expectText: /outcome unconfirmed|refund.*unavailable/i },
      { status: 'COMPLETED', refundableBalance: 215.33, expectAvailableBalance: true, expectText: /refund eligibility/i },
      {
        status: 'PARTIALLY_REFUNDED',
        refundedAmount: 50,
        refundableBalance: 165.33,
        expectAvailableBalance: true,
        expectText: /remaining financial balance/i,
      },
      {
        status: 'REFUNDED',
        refundedAmount: 215.33,
        refundableBalance: 0,
        expectAvailableBalance: false,
        expectText: /fully refunded/i,
      },
      {
        status: 'REFUND_PENDING',
        refundedAmount: 50,
        refundableBalance: 165.33,
        expectAvailableBalance: false,
        expectText: /no additional refund eligibility/i,
      },
      {
        status: 'REFUND_FAILED',
        refundedAmount: 50,
        refundableBalance: 165.33,
        expectAvailableBalance: false,
        expectText: /settled.*failed refund disclosed/i,
      },
    ];

    for (const c of cases) {
      const pay = makePayment({
        status: c.status,
        refundedAmount: c.refundedAmount ?? 0,
        refundableBalance: c.refundableBalance ?? 215.33,
      });
      const summary = buildAdminPaymentMonetarySummary(pay, null);
      expect(summary.showNumericRefundableBalance).toBe(c.expectAvailableBalance);
      expect(summary.eligibilityDisclosure).toMatch(c.expectText);
      if (!c.expectAvailableBalance && c.status !== 'REFUNDED') {
        expect(summary.listBalanceLabel).not.toContain('Bal: $215.33');
        expect(summary.detailBalanceDisplay).not.toContain('$215.33');
      }
    }

    // Confirm PAYMENT_RECORD_STATUS_VALUES matches backend's exact 10 enums (zero CANCELLED)
    expect(PAYMENT_RECORD_STATUS_VALUES).toHaveLength(10);
    expect((PAYMENT_RECORD_STATUS_VALUES as readonly string[]).includes('CANCELLED')).toBe(false);
  });

  it('rejects unsupported monetary precision (>2 decimals), non-finite, currency mismatches, and unsafe integer-cent bounds', () => {
    expect(isStructurallyValidAdminPayment(makePayment({ amount: 159.295 }))).toBe(false);
    expect(isStructurallyValidAdminPayment(makePayment({ refundedAmount: 10.001 }))).toBe(false);
    expect(isStructurallyValidAdminPayment(makePayment({ amount: Number.NaN }))).toBe(false);
    expect(isStructurallyValidAdminPayment(makePayment({ amount: -10 }))).toBe(false);
    expect(isStructurallyValidAdminPayment(makePayment({ currency: 'EUR' }))).toBe(false);
    expect(isStructurallyValidAdminPayment(makePayment({ amount: 9.1e13 }))).toBe(false);

    const invalidRefundPrecision: PaymentRefundDto = {
      id: 1,
      refundReference: 'RFND-PREC',
      paymentId: 101,
      orderId: 501,
      amount: 10.125,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Precision test',
      gatewayRefundId: null,
      simulated: true,
      failureReason: null,
      createdAt: null,
    };
    const breakdown = computeAdminRefundTotalsBreakdown([invalidRefundPrecision], {
      expectedPaymentId: 101,
      expectedOrderId: 501,
      expectedCurrency: 'USD',
    });
    expect(breakdown.isValid).toBe(false);
    expect(breakdown.completedCents).toBeNull();
  });

  it('detects duplicate/foreign refunds, duplicate/mixed transactions, and contradictory payment-vs-refund statuses', () => {
    const baseRefund: PaymentRefundDto = {
      id: 1,
      refundReference: 'RFND-DUP',
      paymentId: 101,
      orderId: 501,
      amount: 50,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Partial refund',
      gatewayRefundId: 'GW-1',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T11:00:00Z',
    };

    // Duplicate refund ID/reference
    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 50, refundableBalance: 165.33 }),
        [baseRefund, { ...baseRefund, id: 2 }],
        false,
      ).status,
    ).toBe('contradictory');

    // Foreign paymentId
    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 50, refundableBalance: 165.33 }),
        [{ ...baseRefund, paymentId: 999 }],
        false,
      ).status,
    ).toBe('contradictory');

    // FAILED payment with COMPLETED refund row -> contradictory
    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'FAILED', refundedAmount: 0, refundableBalance: 215.33 }),
        [baseRefund],
        false,
      ).status,
    ).toBe('contradictory');

    // REFUND_FAILED with historical COMPLETED partial refund -> valid, discloses failed refund cleanly
    const partialThenFailed = reconcileAdminPaymentRefunds(
      makePayment({ status: 'REFUND_FAILED', refundedAmount: 50, refundableBalance: 165.33 }),
      [
        baseRefund,
        {
          ...baseRefund,
          id: 2,
          refundReference: 'RFND-FAIL-2',
          amount: 20,
          status: 'FAILED',
          failureReason: 'Declined',
        },
      ],
      false,
    );
    expect(partialThenFailed.status).toBe('verified');
    expect(partialThenFailed.refundAmountsVerified).toBe(false);

    // REFUND_PENDING with historical COMPLETED partial refund -> valid, verification pending
    const partialThenPending = reconcileAdminPaymentRefunds(
      makePayment({ status: 'REFUND_PENDING', refundedAmount: 50, refundableBalance: 165.33 }),
      [
        baseRefund,
        { ...baseRefund, id: 3, refundReference: 'RFND-PEND-3', amount: 25, status: 'PENDING' },
      ],
      false,
    );
    expect(partialThenPending.status).toBe('verified');
    expect(partialThenPending.refundAmountsVerified).toBe(false);

    // Transaction ledger: allow multiple attempts + smaller partial REFUND tx, reject duplicate or unsupported status
    const validMixedTx = verifyAdminTransactionLedger(
      makePayment({
        transactions: [
          {
            id: 1,
            transactionReference: 'TX-1',
            gatewayTransactionId: null,
            transactionType: 'CHARGE',
            attemptNumber: 1,
            amount: 215.33,
            currency: 'USD',
            paymentMethod: 'CARD',
            status: 'SUCCEEDED',
            simulated: true,
            failureReason: null,
            createdAt: null,
          },
          {
            id: 2,
            transactionReference: 'TX-2',
            gatewayTransactionId: null,
            transactionType: 'REFUND',
            attemptNumber: 2,
            amount: 50,
            currency: 'USD',
            paymentMethod: 'CARD',
            status: 'SUCCEEDED',
            simulated: true,
            failureReason: null,
            createdAt: null,
          },
        ],
      }),
    );
    expect(validMixedTx.status).toBe('verified');

    const dupTx = verifyAdminTransactionLedger(
      makePayment({
        transactions: [
          {
            id: 1,
            transactionReference: 'TX-DUP',
            gatewayTransactionId: null,
            transactionType: 'CHARGE',
            attemptNumber: 1,
            amount: 215.33,
            currency: 'USD',
            paymentMethod: 'CARD',
            status: 'FAILED',
            simulated: true,
            failureReason: 'Timeout',
            createdAt: null,
          },
          {
            id: 2,
            transactionReference: 'TX-DUP',
            gatewayTransactionId: null,
            transactionType: 'CHARGE',
            attemptNumber: 2,
            amount: 215.33,
            currency: 'USD',
            paymentMethod: 'CARD',
            status: 'SUCCEEDED',
            simulated: true,
            failureReason: null,
            createdAt: null,
          },
        ],
      }),
    );
    expect(dupTx.status).toBe('invalid');

    // Additional contradictory payment/refund combinations + currency mismatch + overflow + invalid status
    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 50, refundableBalance: 165.33 }),
        [],
        false,
      ).status,
    ).toBe('contradictory');

    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 215.33, refundableBalance: 0 }),
        [{ ...baseRefund, amount: 215.33 }],
        false,
      ).status,
    ).toBe('contradictory');

    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'REFUNDED', refundedAmount: 200, refundableBalance: 15.33 }),
        [{ ...baseRefund, amount: 200 }],
        false,
      ).status,
    ).toBe('contradictory');

    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'COMPLETED', refundedAmount: 0, refundableBalance: 215.33 }),
        [baseRefund],
        false,
      ).status,
    ).toBe('contradictory');

    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'UNKNOWN', refundedAmount: 0, refundableBalance: 215.33 }),
        [baseRefund],
        false,
      ).status,
    ).toBe('contradictory');

    expect(
      reconcileAdminPaymentRefunds(
        makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 50, refundableBalance: 165.33 }),
        [{ ...baseRefund, currency: 'EUR' }],
        false,
      ).status,
    ).toBe('contradictory');

    expect(
      computeAdminRefundTotalsBreakdown([
        { ...baseRefund, id: 1, refundReference: 'R-OVF-1', amount: 60_000_000_000_000 },
        { ...baseRefund, id: 2, refundReference: 'R-OVF-2', amount: 60_000_000_000_000 },
      ]).isValid,
    ).toBe(false);

    expect(
      verifyAdminTransactionLedger(
        makePayment({
          transactions: [
            {
              id: 5,
              transactionReference: 'TX-BAD-STATUS',
              gatewayTransactionId: null,
              transactionType: 'CHARGE',
              attemptNumber: 1,
              amount: 215.33,
              currency: 'USD',
              paymentMethod: 'CARD',
              status: 'CANCELLED',
              simulated: true,
              failureReason: null,
              createdAt: null,
            },
          ],
        }),
      ).status,
    ).toBe('invalid');
  });

  it('detects refund-to-order divergence, pending inventory deduction, amount mismatches, and operational warnings', () => {
    const settledPayment = makePayment();
    const reservedOrder = makeOrder({ inventoryStatus: 'RESERVED' });
    const pendingInvLink = evaluateAdminPaymentOrderLink(settledPayment, reservedOrder);
    expect(pendingInvLink.status).toBe('verified');
    expect(pendingInvLink.isInventoryDeducted).toBe(false);
    expect(pendingInvLink.message).toContain('physical inventory deduction');

    const partialRefundPayment = makePayment({
      status: 'PARTIALLY_REFUNDED',
      refundedAmount: 50,
      refundableBalance: 165.33,
    });
    const staleCompletedOrder = makeOrder({ paymentStatus: 'COMPLETED' });
    const div = evaluateAdminPaymentOrderLink(partialRefundPayment, staleCompletedOrder);
    expect(div.status).toBe('verified');
    expect(div.hasRefundToOrderDivergence).toBe(true);

    const amountMismatch = evaluateAdminPaymentOrderLink(
      settledPayment,
      makeOrder({ finalAmount: 199.99 }),
    );
    expect(amountMismatch.status).toBe('mismatch');

    const unknownPayment = makePayment({
      status: 'UNKNOWN',
      eventDispatchStatus: 'FAILED',
      eventError: 'Kafka broker unavailable',
      refundedAmount: 10,
      refundableBalance: 10,
    });
    const monetary = buildPaymentMonetarySummary(unknownPayment);
    const sync = reconcilePaymentRefunds(unknownPayment, [], false);
    const attention = resolveAdminOperationalAttention(
      unknownPayment,
      monetary,
      sync,
      amountMismatch,
    );
    expect(attention.map((a) => a.title)).toEqual([
      'Contradictory Monetary Totals',
      'Contradictory Refund Ledger',
      'Gateway Outcome Unknown',
      'Notification / Order Event Dispatch Failed',
      'Associated Order Mismatch',
    ]);
  });

  it('validates refund amounts, reasons, eligibility across all 10 statuses, and qualifies uninspected list balances', () => {
    expect(parseExactRefundAmountInputCents('25.50')).toEqual({ ok: true, cents: 2550, amount: 25.5 });
    expect(parseExactRefundAmountInputCents('0').ok).toBe(false);
    expect(parseExactRefundAmountInputCents('-10').ok).toBe(false);
    expect(parseExactRefundAmountInputCents('10.123').ok).toBe(false);
    expect(parseExactRefundAmountInputCents('1e2').ok).toBe(false);
    expect(validateRefundReasonInput('   ').ok).toBe(false);
    expect(validateRefundReasonInput('Damaged packaging').ok).toBe(true);

    // Uninspected COMPLETED payment list view qualifies as "Reported bal."
    const uninspected = buildAdminPaymentMonetarySummary(makePayment(), null);
    expect(uninspected.listBalanceLabel).toContain('Reported bal.');

    const verifiedSync = {
      status: 'verified' as const,
      refunds: [],
      refundAmountsVerified: true,
      notice: null,
    };
    const verifiedBreakdown = computeAdminRefundTotalsBreakdown([], {
      expectedPaymentId: 101,
      expectedOrderId: 501,
      expectedCurrency: 'USD',
    });

    const eligibleCompleted = evaluateAdminRefundEligibility(
      makePayment(),
      verifiedSync,
      verifiedBreakdown,
      buildAdminPaymentMonetarySummary(makePayment(), verifiedSync),
      null,
    );
    expect(eligibleCompleted.eligible).toBe(true);
    expect(eligibleCompleted.canPartialRefund).toBe(true);
    expect(eligibleCompleted.canFullRefund).toBe(true);
    expect(eligibleCompleted.remainingBalanceCents).toBe(21533);

    // REFUND_FAILED remains eligible when verified ledger has no PENDING refund rows
    const failedPriorPayment = makePayment({ status: 'REFUND_FAILED' });
    const failedRefundRow: PaymentRefundDto = {
      id: 71,
      refundReference: 'RFND-FAIL-71',
      paymentId: 101,
      orderId: 501,
      amount: 50,
      currency: 'USD',
      status: 'FAILED',
      reason: 'Prior failure',
      gatewayRefundId: 'SIM-RFND-FAIL',
      simulated: true,
      failureReason: 'Gateway error',
      createdAt: '2026-12-14T11:00:00Z',
    };
    const failedPriorSync = reconcileAdminPaymentRefunds(failedPriorPayment, [failedRefundRow], false);
    const failedPriorBreakdown = computeAdminRefundTotalsBreakdown([failedRefundRow], {
      expectedPaymentId: 101,
      expectedOrderId: 501,
      expectedCurrency: 'USD',
    });
    const eligibleAfterFailed = evaluateAdminRefundEligibility(
      failedPriorPayment,
      failedPriorSync,
      failedPriorBreakdown,
      buildAdminPaymentMonetarySummary(failedPriorPayment, failedPriorSync),
      null,
    );
    expect(eligibleAfterFailed.eligible).toBe(true);
    expect(eligibleAfterFailed.hasPriorFailedRefund).toBe(true);

    // Disallowed states & unverified/blocked gates fail closed
    for (const badStatus of [
      'INITIATED',
      'PENDING',
      'PROCESSING',
      'FAILED',
      'UNKNOWN',
      'REFUND_PENDING',
      'REFUNDED',
    ] as const) {
      const badPay = makePayment({
        status: badStatus,
        refundedAmount: badStatus === 'REFUNDED' ? 215.33 : 0,
        refundableBalance: badStatus === 'REFUNDED' ? 0 : 215.33,
      });
      const res = evaluateAdminRefundEligibility(
        badPay,
        verifiedSync,
        verifiedBreakdown,
        buildAdminPaymentMonetarySummary(badPay, verifiedSync),
        null,
      );
      expect(res.eligible).toBe(false);
    }

    expect(
      evaluateAdminRefundEligibility(
        makePayment(),
        { status: 'unavailable', refunds: [], refundAmountsVerified: false, notice: 'Down' },
        verifiedBreakdown,
        buildAdminPaymentMonetarySummary(makePayment(), null),
        null,
      ).eligible,
    ).toBe(false);

    expect(
      evaluateAdminRefundEligibility(
        makePayment(),
        verifiedSync,
        verifiedBreakdown,
        buildAdminPaymentMonetarySummary(makePayment(), verifiedSync),
        null,
        { unresolvedBlocked: true },
      ).eligible,
    ).toBe(false);
  });

  it('preserves strict customer vs admin refund/transaction validation parity across trimmed whitespace and duplicate refs', () => {
    const txLower = {
      id: 9,
      transactionReference: '  TX-TRIM-9  ',
      gatewayTransactionId: null,
      transactionType: 'charge',
      attemptNumber: 1,
      amount: 100,
      currency: 'usd',
      paymentMethod: 'card',
      status: 'succeeded',
      simulated: true,
      failureReason: null,
      createdAt: null,
    };
    const txLedger = verifyAdminTransactionLedger(makePayment({ amount: 100, refundableBalance: 100, transactions: [txLower] }));
    expect(txLedger.status).toBe('verified');

    // Duplicate trimmed refundReference rejected by computeAdminRefundTotalsBreakdown
    const breakdownDup = computeAdminRefundTotalsBreakdown(
      [
        {
          id: 1,
          refundReference: 'RF-DUP',
          paymentId: 101,
          orderId: 501,
          amount: 10,
          currency: 'USD',
          status: 'COMPLETED',
          reason: 'A',
          gatewayRefundId: null,
          simulated: true,
          failureReason: null,
          createdAt: null,
        },
        {
          id: 2,
          refundReference: '  RF-DUP  ',
          paymentId: 101,
          orderId: 501,
          amount: 10,
          currency: 'USD',
          status: 'COMPLETED',
          reason: 'B',
          gatewayRefundId: null,
          simulated: true,
          failureReason: null,
          createdAt: null,
        },
      ],
      { expectedPaymentId: 101, expectedOrderId: 501, expectedCurrency: 'USD' },
    );
    expect(breakdownDup.isValid).toBe(false);

    // CR-04: canonicalizes lowercase admin refund statuses without affecting strict monetary checks
    const lowerSync = reconcileAdminPaymentRefunds(
      makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 50, refundableBalance: 165.33 }),
      [
        {
          id: 9,
          refundReference: 'RF-LOWER-9',
          paymentId: 101,
          orderId: 501,
          amount: 50,
          currency: ' usd ',
          status: ' completed ',
          reason: 'Trimmed case',
          gatewayRefundId: null,
          simulated: true,
          failureReason: null,
          createdAt: null,
        },
      ],
      false,
    );
    expect(lowerSync.status).toBe('verified');
    expect(lowerSync.refunds[0]?.status).toBe('COMPLETED');
    expect(lowerSync.refunds[0]?.currency).toBe('USD');
  });
});
