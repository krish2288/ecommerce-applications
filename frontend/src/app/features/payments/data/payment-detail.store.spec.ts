import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import { PaymentDetailStore } from './payment-detail.store';
import { PaymentDto, PaymentRefundDto } from './payment.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-2026-0091',
    customerId: 10,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    paymentClaimStatus: 'COMPLETED',
    reconciliationStatus: 'NONE',
    totalAmount: 100,
    shippingAmount: 0,
    taxAmount: 18,
    finalAmount: 118,
    shippingAddress: '120 Nordic Way, Oslo',
    failureReason: null,
    createdAt: '2026-12-13T12:00:00Z',
    items: [],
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

function makeRefund(overrides: Partial<PaymentRefundDto> = {}): PaymentRefundDto {
  return {
    id: 7,
    refundReference: 'RFND-AAA111',
    paymentId: 50,
    orderId: 91,
    amount: 40,
    currency: 'USD',
    status: 'COMPLETED',
    reason: 'Partial item return',
    gatewayRefundId: 'SIM-RFND-1',
    simulated: true,
    failureReason: null,
    createdAt: '2026-12-13T13:00:00Z',
    ...overrides,
  };
}

describe('PaymentDetailStore', () => {
  function setup(mocks?: {
    getPaymentById?: ReturnType<typeof vi.fn>;
    getPaymentRefunds?: ReturnType<typeof vi.fn>;
    getOrderById?: ReturnType<typeof vi.fn>;
  }) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const getPaymentById = mocks?.getPaymentById ?? vi.fn();
    const getPaymentRefunds = mocks?.getPaymentRefunds ?? vi.fn().mockReturnValue(of([]));
    const getOrderById = mocks?.getOrderById ?? vi.fn().mockReturnValue(of(makeOrder()));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentDetailStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            getPaymentById,
            getPaymentRefunds,
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getOrderById,
          },
        },
      ],
    });

    return {
      store: TestBed.inject(PaymentDetailStore),
      getPaymentById,
      getPaymentRefunds,
      getOrderById,
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('rejects invalid payment IDs with zero API calls', () => {
    const { store, getPaymentById, getOrderById, getPaymentRefunds } = setup();

    store.loadPayment('abc');
    expect(store.loadState()).toBe('invalid-id');

    store.loadPayment('0');
    expect(store.loadState()).toBe('invalid-id');

    store.loadPayment('-15');
    expect(store.loadState()).toBe('invalid-id');

    expect(getPaymentById).not.toHaveBeenCalled();
    expect(getOrderById).not.toHaveBeenCalled();
    expect(getPaymentRefunds).not.toHaveBeenCalled();
  });

  it('validates ownership BEFORE dependent order or refund queries', () => {
    const getPaymentById = vi.fn().mockReturnValueOnce(of(makePayment({ customerId: 999 })));
    const { store, getOrderById, getPaymentRefunds } = setup({ getPaymentById });

    store.loadPayment('50');
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(store.payment()).toBeNull();
    expect(getOrderById).not.toHaveBeenCalled();
    expect(getPaymentRefunds).not.toHaveBeenCalled();
  });

  it('loads settled payment with linked order confirmation receipt eligibility and skips unnecessary refunds fetch', () => {
    const getPaymentById = vi.fn().mockReturnValueOnce(of(makePayment()));
    const getOrderById = vi.fn().mockReturnValueOnce(of(makeOrder()));
    const { store, getPaymentRefunds } = setup({ getPaymentById, getOrderById });

    store.loadPayment('50');
    expect(store.loadState()).toBe('loaded');
    expect(store.payment()?.paymentReference).toBe('PAY-12345678');
    expect(store.orderContext()?.status).toBe('verified');
    expect(store.orderContext()?.order?.orderNumber).toBe('ORD-2026-0091');
    expect(store.orderContext()?.confirmationEval?.receiptPermitted).toBe(true);
    expect(store.orderContext()?.confirmationEval?.printPermitted).toBe(true);
    expect(getPaymentRefunds).not.toHaveBeenCalled();
  });

  it('preserves legacy V2->V3 historical-completed receipt compatibility', () => {
    const legacyPayment = makePayment({
      gatewayTransactionId: null,
      transactionDate: null,
      transactions: [],
      refunds: [],
    });
    const legacyOrder = makeOrder({
      paymentClaimStatus: 'NONE',
      inventoryStatus: 'PENDING',
      reconciliationStatus: 'NONE',
    });

    const { store } = setup({
      getPaymentById: vi.fn().mockReturnValueOnce(of(legacyPayment)),
      getOrderById: vi.fn().mockReturnValueOnce(of(legacyOrder)),
    });

    store.loadPayment('50');
    expect(store.loadState()).toBe('loaded');
    expect(store.orderContext()?.confirmationEval?.kind).toBe('historical-completed');
    expect(store.orderContext()?.confirmationEval?.receiptPermitted).toBe(true);
  });

  it('fetches dedicated /refunds endpoint when refund activity exists and reconciles partial refunds', () => {
    const refund = makeRefund();
    const partialPayment = makePayment({
      status: 'PARTIALLY_REFUNDED',
      amount: 118,
      refundedAmount: 40,
      refundableBalance: 78,
      refunds: [refund],
    });
    const getPaymentById = vi.fn().mockReturnValueOnce(of(partialPayment));
    const getPaymentRefunds = vi.fn().mockReturnValueOnce(of([refund]));
    const getOrderById = vi.fn().mockReturnValueOnce(of(makeOrder()));

    const { store } = setup({ getPaymentById, getPaymentRefunds, getOrderById });

    store.loadPayment('50');
    expect(store.loadState()).toBe('loaded');
    expect(getPaymentRefunds).toHaveBeenCalledWith(50);
    expect(store.refundSync()?.status).toBe('verified');
    expect(store.refunds().length).toBe(1);
    expect(store.monetary()?.refundedAmount).toBe(40);
    expect(store.monetary()?.refundableBalance).toBe(78);
    expect(store.orderContext()?.confirmationEval?.kind).toBe('refund-related');
    expect(store.orderContext()?.confirmationEval?.receiptPermitted).toBe(true);
  });

  it('degrades gracefully if Order Service or /refunds is 503 unavailable without fabricating receipt permission', () => {
    const refund = makeRefund();
    const partialPayment = makePayment({
      status: 'PARTIALLY_REFUNDED',
      amount: 118,
      refundedAmount: 40,
      refundableBalance: 78,
      refunds: [refund],
    });
    const err503 = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Service temporarily unavailable',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/orders/91',
      isNetworkError: false,
    });

    const { store } = setup({
      getPaymentById: vi.fn().mockReturnValueOnce(of(partialPayment)),
      getOrderById: vi.fn().mockReturnValueOnce(throwError(() => err503)),
      getPaymentRefunds: vi.fn().mockReturnValueOnce(throwError(() => err503)),
    });

    store.loadPayment('50');
    expect(store.loadState()).toBe('loaded');
    expect(store.orderContext()?.status).toBe('unavailable');
    expect(store.orderContext()?.confirmationEval).toBeNull();
    expect(store.refundSync()?.status).toBe('unavailable');
    expect(store.refundSync()?.refundAmountsVerified).toBe(false);
    expect(store.refunds()).toEqual([refund]);
  });

  it('disables adjusted receipt printing on contradictory /refunds data and rejects mismatched order amounts', () => {
    const refund = makeRefund();
    const partialPayment = makePayment({
      status: 'PARTIALLY_REFUNDED',
      amount: 118,
      refundedAmount: 40,
      refundableBalance: 78,
      refunds: [refund],
    });

    const contradictoryStore = setup({
      getPaymentById: vi.fn().mockReturnValueOnce(of(partialPayment)),
      getOrderById: vi.fn().mockReturnValueOnce(of(makeOrder({ finalAmount: 118 }))),
      getPaymentRefunds: vi.fn().mockReturnValueOnce(of([{ ...refund, amount: 20 }])),
    });
    contradictoryStore.store.loadPayment('50');
    expect(contradictoryStore.store.refundSync()?.status).toBe('contradictory');
    expect(contradictoryStore.store.refundSync()?.refundAmountsVerified).toBe(false);
    expect(contradictoryStore.store.orderContext()?.confirmationEval?.printPermitted).toBe(false);

    TestBed.resetTestingModule();

    const mismatchedOrderStore = setup({
      getPaymentById: vi.fn().mockReturnValueOnce(of(makePayment({ amount: 118 }))),
      getOrderById: vi.fn().mockReturnValueOnce(of(makeOrder({ finalAmount: 999 }))),
    });
    mismatchedOrderStore.store.loadPayment('50');
    expect(mismatchedOrderStore.store.orderContext()?.status).toBe('mismatch');
    expect(mismatchedOrderStore.store.orderContext()?.confirmationEval).toBeNull();
  });

  it('blocks receipt access for FAILED and UNKNOWN payments and clears state on session switch', () => {
    const failedPayment = makePayment({ status: 'FAILED', transactionDate: null });
    const failedOrder = makeOrder({
      orderStatus: 'FAILED',
      paymentStatus: 'FAILED',
      inventoryStatus: 'RELEASED',
      paymentClaimStatus: 'FAILED',
    });

    const pending$ = new Subject<PaymentDto>();
    const getPaymentById = vi
      .fn()
      .mockReturnValueOnce(of(failedPayment))
      .mockReturnValueOnce(pending$);
    const getOrderById = vi.fn().mockReturnValueOnce(of(failedOrder));

    const { store, epochSig, userSig } = setup({ getPaymentById, getOrderById });

    store.loadPayment('50');
    expect(store.loadState()).toBe('loaded');
    expect(store.orderContext()?.confirmationEval?.receiptPermitted).toBe(false);
    expect(store.monetary()?.settledAmount).toBe(0);

    // Trigger another load then switch session mid-flight
    store.loadPayment('51');
    epochSig.set(2);
    userSig.set({
      userId: 20,
      email: 'beta@brevik.test',
      firstName: 'Beta',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    pending$.next(makePayment({ id: 51, customerId: 10 }));
    expect(store.payment()).toBeNull();
    expect(store.loadState()).toBe('idle');
  });

  it('never infers order sync confirmation solely from SENT eventDispatchStatus when order is unavailable or still PENDING', () => {
    const completedPayment = makePayment({ status: 'COMPLETED', eventDispatchStatus: 'SENT' });
    const pendingOrder = makeOrder({ paymentStatus: 'PENDING' });

    const pendingOrderSetup = setup({
      getPaymentById: vi.fn().mockReturnValueOnce(of(completedPayment)),
      getOrderById: vi.fn().mockReturnValueOnce(of(pendingOrder)),
    });
    pendingOrderSetup.store.loadPayment('50');
    expect(pendingOrderSetup.store.eventDispatchLabel()).toBe(
      'Event dispatched (order reflection unverified)',
    );
    expect(pendingOrderSetup.store.syncBadge()?.label).toBe('Event dispatched');

    TestBed.resetTestingModule();

    const verifiedOrderSetup = setup({
      getPaymentById: vi.fn().mockReturnValueOnce(of(completedPayment)),
      getOrderById: vi.fn().mockReturnValueOnce(of(makeOrder({ paymentStatus: 'COMPLETED' }))),
    });
    verifiedOrderSetup.store.loadPayment('50');
    expect(verifiedOrderSetup.store.eventDispatchLabel()).toBe(
      'Event dispatched (order reflects payment)',
    );
  });
});
