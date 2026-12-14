import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { AdminRefundSubmitOutcome, PaymentDto, PaymentRefundDto, PaymentStatsDto } from '../../payments/data/payment.model';
import { AdminPaymentStore, RefundExecutionResult } from './admin-payment.store';
import { createDefaultAdminPaymentQuery } from './admin-payment.utils';
import { ADMIN_REFUND_UNRESOLVED_STORAGE_KEY } from './admin-refund-mutation-registry.service';

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 10,
    paymentReference: 'PAY-1000',
    orderId: 50,
    customerId: 7,
    amount: 140.0,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 140.0,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-GW-10',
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
    id: 50,
    orderNumber: 'ORD-50',
    customerId: 7,
    totalAmount: 120.0,
    taxAmount: 20.0,
    shippingAmount: 0,
    finalAmount: 140.0,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '14 Cedar Rd',
    failureReason: null,
    items: [],
    createdAt: '2026-12-14T09:50:00Z',
    ...overrides,
  };
}

function makePage(items: PaymentDto[], overrides: Partial<PageResponse<PaymentDto>> = {}): PageResponse<PaymentDto> {
  return {
    content: items,
    number: 0,
    size: 20,
    totalElements: items.length,
    totalPages: 1,
    first: true,
    last: true,
    empty: items.length === 0,
    ...overrides,
  };
}

describe('AdminPaymentStore', () => {
  function setup() {
    sessionStorage.clear();
    localStorage.clear();

    const epoch = signal(1);
    const user = signal<AuthUser | null>({
      userId: 100,
      email: 'admin1@brevik.test',
      firstName: 'Ops',
      lastName: 'One',
      role: 'ADMIN',
    });

    const getAllPayments = vi.fn().mockReturnValue(of(makePage([makePayment()])));
    const getPaymentsByCustomerId = vi.fn().mockReturnValue(of(makePage([])));
    const getPaymentStats = vi.fn().mockReturnValue(
      of<PaymentStatsDto>({
        totalPayments: 1,
        successfulPayments: 1,
        failedPayments: 0,
        pendingPayments: 0,
        refundedPayments: 0,
      }),
    );
    const getPaymentById = vi.fn().mockReturnValue(of(makePayment()));
    const lookupPaymentByOrderId = vi.fn();
    const getPaymentRefunds = vi.fn().mockReturnValue(of<PaymentRefundDto[]>([]));
    const lookupAdminRefundOperation = vi.fn();
    const refundPayment = vi.fn();
    const getOrderById = vi.fn().mockReturnValue(of(makeOrder()));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminPaymentStore,
        {
          provide: AuthStore,
          useValue: {
            sessionEpoch: epoch.asReadonly(),
            user: user.asReadonly(),
            isAuthenticated: computed(() => user() !== null),
            isAdmin: computed(() => user()?.role === 'ADMIN'),
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            getAllPayments,
            getPaymentsByCustomerId,
            getPaymentStats,
            getPaymentById,
            lookupPaymentByOrderId,
            getPaymentRefunds,
            lookupAdminRefundOperation,
            refundPayment,
          },
        },
        {
          provide: OrderApiService,
          useValue: { getOrderById },
        },
      ],
    });

    return {
      store: TestBed.inject(AdminPaymentStore),
      epoch,
      user,
      getAllPayments,
      getPaymentsByCustomerId,
      getPaymentStats,
      getPaymentById,
      lookupPaymentByOrderId,
      getPaymentRefunds,
      lookupAdminRefundOperation,
      refundPayment,
      getOrderById,
    };
  }

  it('loads paginated payments and stats without N+1 per-row refund/order requests and leaves browser storage empty', () => {
    const { store, getOrderById, getPaymentRefunds } = setup();

    store.loadPaymentsAndStats(createDefaultAdminPaymentQuery(), null);

    expect(store.listStatus()).toBe('loaded');
    expect(store.payments().length).toBe(1);
    expect(store.statsStatus()).toBe('loaded');
    expect(store.stats()?.unbucketedPaymentsCount).toBe(0);
    expect(getOrderById).not.toHaveBeenCalled();
    expect(getPaymentRefunds).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it('triggers out-of-range page recovery when requested page exceeds totalPages or is non-zero on empty collections', () => {
    const { store, getAllPayments } = setup();
    getAllPayments
      .mockReturnValueOnce(
        of(makePage([], { number: 5, totalElements: 22, totalPages: 2, empty: true })),
      )
      .mockReturnValueOnce(
        of(makePage([], { number: 3, totalElements: 0, totalPages: 0, empty: true })),
      );

    store.loadPaymentsAndStats({ ...createDefaultAdminPaymentQuery(), page: 5 }, null);
    expect(store.outOfRangeRecoveryPage()).toBe(1);

    store.loadPaymentsAndStats({ ...createDefaultAdminPaymentQuery(), page: 3 }, null);
    expect(store.outOfRangeRecoveryPage()).toBe(0);
  });

  it('discards delayed list and detail responses after ADMIN-to-ADMIN switch or sessionEpoch change', () => {
    const { store, epoch, user, getAllPayments, getPaymentById } = setup();
    const listSubject = new Subject<PageResponse<PaymentDto>>();
    const detailSubject = new Subject<PaymentDto>();
    getAllPayments.mockReturnValueOnce(listSubject);
    getPaymentById.mockReturnValueOnce(detailSubject);

    store.loadPaymentsAndStats(createDefaultAdminPaymentQuery(), 10);
    expect(store.listStatus()).toBe('loading');
    expect(store.detailStatus()).toBe('loading');

    // Switch to another ADMIN session before delayed responses arrive
    epoch.update((e) => e + 1);
    user.set({
      userId: 101,
      email: 'admin2@brevik.test',
      firstName: 'Ops',
      lastName: 'Two',
      role: 'ADMIN',
    });
    TestBed.flushEffects();

    listSubject.next(makePage([makePayment({ id: 99, paymentReference: 'PAY-OLD-ADMIN' })]));
    detailSubject.next(makePayment({ id: 10, paymentReference: 'PAY-OLD-DETAIL' }));

    expect(store.payments()).toEqual([]);
    expect(store.detailPayment()).toBeNull();
    expect(store.listStatus()).toBe('idle');
    expect(store.stats()).toBeNull();
  });

  it('ignores stale selection responses when quickly switching from Payment 10 to Payment 20', () => {
    const { store, getPaymentById, getOrderById } = setup();
    const slowPayment10 = new Subject<PaymentDto>();
    const fastPayment20 = makePayment({ id: 20, paymentReference: 'PAY-20', orderId: 77 });
    getPaymentById.mockReturnValueOnce(slowPayment10).mockReturnValueOnce(of(fastPayment20));
    getOrderById.mockReturnValueOnce(of(makeOrder({ id: 77, orderNumber: 'ORD-77' })));

    store.inspectPaymentById(10);
    store.inspectPaymentById(20);
    slowPayment10.next(makePayment({ id: 10, paymentReference: 'PAY-10' }));

    expect(store.selectedPaymentId()).toBe(20);
    expect(store.detailPayment()?.paymentReference).toBe('PAY-20');
    expect(store.orderVerification()?.order?.id).toBe(77);
  });

  it('surfaces contradictory refund totals honestly instead of replacing backend amounts with frontend calculations', () => {
    const { store, getPaymentById, getPaymentRefunds } = setup();
    const payment = makePayment({
      id: 30,
      orderId: 50,
      status: 'PARTIALLY_REFUNDED',
      amount: 140,
      refundedAmount: 50,
      refundableBalance: 90,
    });
    getPaymentById.mockReturnValueOnce(of(payment));
    getPaymentRefunds.mockReturnValueOnce(
      of<PaymentRefundDto[]>([
        {
          id: 900,
          refundReference: 'RFND-900',
          paymentId: 30,
          orderId: 50,
          amount: 25,
          currency: 'USD',
          status: 'COMPLETED',
          reason: 'Mismatched refund record',
          gatewayRefundId: 'GW-R-900',
          simulated: true,
          failureReason: null,
          createdAt: '2026-12-14T11:00:00Z',
        },
      ]),
    );

    store.inspectPaymentById(30);

    expect(store.detailStatus()).toBe('loaded');
    expect(store.refundSync()?.status).toBe('contradictory');
    expect(store.refundSync()?.refundAmountsVerified).toBe(false);
    expect(store.detailAttentionItems().some((i) => i.title === 'Contradictory Refund Ledger')).toBe(
      true,
    );
  });

  it('immediately clears financial state on 403 authorization failure', () => {
    const { store, getAllPayments } = setup();
    store.loadPaymentsAndStats(createDefaultAdminPaymentQuery(), null);
    expect(store.payments().length).toBe(1);

    getAllPayments.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'FORBIDDEN',
            status: 403,
            errorCode: 'FORBIDDEN',
            message: 'Forbidden',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/api/payments',
            isNetworkError: false,
          }),
      ),
    );

    store.loadPaymentsAndStats(createDefaultAdminPaymentQuery(), null);

    expect(store.listStatus()).toBe('unauthorized');
    expect(store.payments()).toEqual([]);
    expect(store.stats()).toBeNull();
    expect(store.detailPayment()).toBeNull();
  });

  it('always fetches independent refunds on detail inspection and catches contradictory refund records even on FAILED or COMPLETED payments', () => {
    const { store, getPaymentById, getPaymentRefunds } = setup();
    const failedPay = makePayment({
      id: 41,
      orderId: 50,
      status: 'FAILED',
      amount: 140,
      refundedAmount: 0,
      refundableBalance: 140,
      refunds: [],
    });
    getPaymentById.mockReturnValueOnce(of(failedPay));
    getPaymentRefunds.mockReturnValueOnce(
      of<PaymentRefundDto[]>([
        {
          id: 901,
          refundReference: 'RFND-UNEXPECTED',
          paymentId: 41,
          orderId: 50,
          amount: 40,
          currency: 'USD',
          status: 'COMPLETED',
          reason: 'Corrupt completed refund on failed charge',
          gatewayRefundId: 'GW-901',
          simulated: true,
          failureReason: null,
          createdAt: '2026-12-14T11:00:00Z',
        },
      ]),
    );

    store.inspectPaymentById(41);

    expect(getPaymentRefunds).toHaveBeenCalledWith(41);
    expect(store.refundSync()?.status).toBe('contradictory');
    expect(store.detailMonetarySummary()?.showNumericRefundableBalance).toBe(false);
    expect(store.detailRefundBreakdown().isValid).toBe(false);
  });

  it('marks refund verification unavailable without claiming verified totals when GET /refunds errors', () => {
    const { store, getPaymentById, getPaymentRefunds } = setup();
    const partialPay = makePayment({
      id: 42,
      orderId: 50,
      status: 'PARTIALLY_REFUNDED',
      amount: 140,
      refundedAmount: 40,
      refundableBalance: 100,
    });
    getPaymentById.mockReturnValueOnce(of(partialPay));
    getPaymentRefunds.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            message: 'Refund ledger temporarily unavailable',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/api/payments/42/refunds',
            isNetworkError: false,
          }),
      ),
    );

    store.inspectPaymentById(42);

    expect(store.refundSync()?.status).toBe('unavailable');
    expect(store.refundSync()?.refundAmountsVerified).toBe(false);
    expect(store.detailMonetarySummary()?.showNumericRefundableBalance).toBe(false);
    expect(store.detailAttentionItems().some((i) => i.title === 'Refund Verification Unavailable')).toBe(
      true,
    );
  });

  it('prevents duplicate refund submission, persists write-ahead recovery on interruption, and reconciles on verify without auto-replay', () => {
    const { store, getPaymentById, getPaymentRefunds, lookupAdminRefundOperation, refundPayment } =
      setup();
    store.loadPaymentsAndStats(createDefaultAdminPaymentQuery(), null);
    store.inspectPaymentById(10);

    const inflight$ = new Subject<AdminRefundSubmitOutcome>();
    refundPayment.mockReturnValueOnce(inflight$.asObservable());

    let firstResult: RefundExecutionResult | undefined;
    store.submitRefund(
      { paymentId: 10, mode: 'partial', amountCents: 4000, reason: 'Partial goodwill credit' },
      (r) => (firstResult = r),
    );
    expect(store.isMutating()).toBe(true);
    expect(refundPayment).toHaveBeenCalledTimes(1);

    // Concurrent second submit is blocked immediately without touching API
    let secondResult: RefundExecutionResult | undefined;
    store.submitRefund(
      { paymentId: 10, mode: 'partial', amountCents: 4000, reason: 'Duplicate click' },
      (r) => (secondResult = r),
    );
    expect(secondResult?.accepted).toBe(false);
    expect(refundPayment).toHaveBeenCalledTimes(1);

    // Simulate interrupted HTTP response
    inflight$.next({
      kind: 'ambiguous',
      httpStatus: null,
      errorCode: null,
      message: 'Network drop after POST',
    });
    inflight$.complete();

    expect(firstResult?.outcome).toBe('ambiguous');
    expect(store.isMutating()).toBe(false);
    const unresolvedKey = store.detailUnresolvedRefund()?.idempotencyKey ?? '';
    expect(unresolvedKey).toBeTruthy();
    expect(store.detailRefundEligibility().eligible).toBe(false);
    expect(sessionStorage.getItem(ADMIN_REFUND_UNRESOLVED_STORAGE_KEY)).not.toBeNull();

    // First verify while absent on server -> stays locked even if dismissed
    getPaymentById.mockReturnValueOnce(of(makePayment({ id: 10 })));
    lookupAdminRefundOperation.mockReturnValueOnce(
      of({
        found: false,
        usedOnDifferentPayment: false,
        paymentId: 10,
        idempotencyKey: unresolvedKey,
        refund: null,
      }),
    );
    store.verifyUnresolvedRefund(10);
    expect(store.detailUnresolvedRefund()?.verificationStatus).toBe('verified-absent');
    store.dismissUnresolvedRefundNotice(10);
    expect(store.detailUnresolvedRefund()).not.toBeNull();
    expect(store.detailRefundEligibility().eligible).toBe(false);

    // Server actually committed the exact refund operation; verifyUnresolvedRefund reconciles read-only via GET
    const committedRefund: PaymentRefundDto = {
      id: 955,
      refundReference: 'RFND-955',
      paymentId: 10,
      orderId: 50,
      amount: 40,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Partial goodwill credit',
      gatewayRefundId: 'SIM-RFND-955',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T10:15:00Z',
    };
    getPaymentById.mockReturnValueOnce(
      of(
        makePayment({
          id: 10,
          status: 'PARTIALLY_REFUNDED',
          refundedAmount: 40,
          refundableBalance: 100,
          refunds: [committedRefund],
        }),
      ),
    );
    getPaymentRefunds.mockReturnValueOnce(of([committedRefund]));
    lookupAdminRefundOperation.mockReturnValueOnce(
      of({
        found: true,
        usedOnDifferentPayment: false,
        paymentId: 10,
        idempotencyKey: unresolvedKey,
        refund: committedRefund,
      }),
    );

    store.verifyUnresolvedRefund(10);
    expect(refundPayment).toHaveBeenCalledTimes(1);
    expect(store.detailUnresolvedRefund()).toBeNull();
    expect(store.detailPayment()?.status).toBe('PARTIALLY_REFUNDED');
    expect(store.refundNotice()?.kind).toBe('success');
  });

  it('drops in-flight refund response cleanly if ADMIN switches accounts or sessionEpoch changes', () => {
    const { store, user, epoch, refundPayment } = setup();
    store.inspectPaymentById(10);

    const inflight$ = new Subject<AdminRefundSubmitOutcome>();
    refundPayment.mockReturnValueOnce(inflight$.asObservable());

    let callbackInvoked = false;
    store.submitRefund(
      { paymentId: 10, mode: 'full', amountCents: 14000, reason: 'Session switch test' },
      () => (callbackInvoked = true),
    );

    epoch.set(2);
    user.set({
      userId: 200,
      email: 'admin2@brevik.test',
      firstName: 'Ops',
      lastName: 'Two',
      role: 'ADMIN',
    });
    TestBed.flushEffects();

    inflight$.next({
      kind: 'completed',
      httpStatus: 201,
      message: 'Refund processed',
      refund: {
        id: 88,
        refundReference: 'RFND-88',
        paymentId: 10,
        orderId: 50,
        amount: 140,
        currency: 'USD',
        status: 'COMPLETED',
        reason: 'Session switch test',
        gatewayRefundId: 'SIM-RFND-88',
        simulated: true,
        failureReason: null,
        createdAt: '2026-12-14T10:20:00Z',
      },
    });
    inflight$.complete();

    expect(callbackInvoked).toBe(false);
    expect(store.detailPayment()).toBeNull();
    expect(store.refundNotice()).toBeNull();
  });
});
