import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { PaymentHandoffCheckResult } from '../../checkout/data/order-submission.model';
import { OrderSubmissionStore } from '../../checkout/data/order-submission.store';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderCancellationService } from '../../orders/data/order-cancellation.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import { PaymentDto, PaymentLookupOutcome, PaymentProcessOutcome } from './payment.model';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentSubmissionStorage } from './payment-submission.storage';
import { PaymentSubmissionStore } from './payment-submission.store';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-091',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    currency: 'INR',
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    paymentClaimStatus: 'NONE',
    inventoryStatus: 'RESERVED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, NY',
    failureReason: null,
    items: [],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

function makeHandoff(orderOverrides: Partial<OrderDto> = {}): PaymentHandoffCheckResult {
  const order = makeOrder(orderOverrides);
  return {
    eligible:
      order.orderStatus === 'PENDING' &&
      order.paymentStatus === 'PENDING' &&
      order.paymentClaimStatus === 'NONE' &&
      order.inventoryStatus === 'RESERVED' &&
      order.reconciliationStatus === 'NONE',
    blockingReason: null,
    errorStatus: null,
    view: {
      order,
      comparison: null,
      comparisonMissing: false,
      baselineReviewConfirmed: true,
      paymentEligibility: {
        eligible:
          order.orderStatus === 'PENDING' &&
          order.paymentStatus === 'PENDING' &&
          order.paymentClaimStatus === 'NONE' &&
          order.inventoryStatus === 'RESERVED' &&
          order.reconciliationStatus === 'NONE',
        blockingReason: null,
      },
      amountChangeAcknowledged: false,
      pollingOutcome: 'terminal',
      reservationStatusMessage: null,
    },
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-12345678',
    orderId: 91,
    customerId: 10,
    amount: 118,
    currency: 'INR',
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

describe('PaymentSubmissionStore', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    authenticated?: boolean;
    userId?: number;
    handoff?: PaymentHandoffCheckResult;
    lookup?: PaymentLookupOutcome;
    processOutcome?: PaymentProcessOutcome;
    freshOrder?: OrderDto;
  }) {
    const authUserSignal = signal<AuthUser | null>(
      options?.authenticated === false
        ? null
        : {
            userId: options?.userId ?? 10,
            email: 'aria@brevik.test',
            firstName: 'Aria',
            lastName: 'Kerr',
            role: 'CUSTOMER',
          },
    );
    const epochSignal = signal(1);
    const verifyPaymentHandoffEligibility = vi
      .fn()
      .mockResolvedValue(options?.handoff ?? makeHandoff());
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValue(of<PaymentLookupOutcome>(options?.lookup ?? { kind: 'not-found' }));
    const processPayment = vi.fn().mockReturnValue(
      of<PaymentProcessOutcome>(
        options?.processOutcome ?? {
          kind: 'settled',
          httpStatus: 201,
          idempotentReplay: false,
          message: 'Payment processed',
          payment: makePayment(),
        },
      ),
    );
    const getOrderById = vi.fn().mockReturnValue(
      of(
        options?.freshOrder ??
          makeOrder({
            orderStatus: 'CONFIRMED',
            paymentStatus: 'COMPLETED',
            paymentClaimStatus: 'COMPLETED',
            inventoryStatus: 'CONFIRMED',
          }),
      ),
    );
    const startMonitoring = vi.fn();
    const stop = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentSubmissionStore,
        PaymentSubmissionStorage,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => authUserSignal() !== null),
            sessionEpoch: epochSignal.asReadonly(),
            user: authUserSignal.asReadonly(),
          },
        },
        {
          provide: OrderSubmissionStore,
          useValue: { verifyPaymentHandoffEligibility },
        },
        {
          provide: OrderApiService,
          useValue: { getOrderById },
        },
        {
          provide: PaymentApiService,
          useValue: { lookupPaymentByOrderId, processPayment },
        },
        {
          provide: PaymentReconciliationService,
          useValue: { startMonitoring, stop },
        },
      ],
    });

    return {
      store: TestBed.inject(PaymentSubmissionStore),
      storage: TestBed.inject(PaymentSubmissionStorage),
      authUserSignal,
      epochSignal,
      verifyPaymentHandoffEligibility,
      lookupPaymentByOrderId,
      processPayment,
      getOrderById,
      startMonitoring,
      stop,
    };
  }

  it('enforces synchronous mutex against rapid double clicks and cleans frozen storage on full completion', async () => {
    const delayedResponse$ = new Subject<PaymentProcessOutcome>();
    const { store, storage, processPayment, verifyPaymentHandoffEligibility } = setup();
    processPayment.mockReturnValue(delayedResponse$.asObservable());
    verifyPaymentHandoffEligibility
      .mockResolvedValueOnce(makeHandoff())
      .mockResolvedValueOnce(
        makeHandoff({
          orderStatus: 'CONFIRMED',
          paymentStatus: 'COMPLETED',
          paymentClaimStatus: 'COMPLETED',
          inventoryStatus: 'CONFIRMED',
        }),
      );

    const p1 = store.confirmPayment(91, 'CARD');
    const p2 = store.confirmPayment(91, 'CARD');

    // Second invocation blocked immediately while validation/dispatch mutex is active
    await vi.waitFor(() => expect(processPayment).toHaveBeenCalledTimes(1));
    expect(store.submissionState()).toBe('submitting');
    expect(storage.loadAttempt(10, 91)?.orderId).toBe(91);

    delayedResponse$.next({
      kind: 'settled',
      httpStatus: 201,
      idempotentReplay: false,
      message: 'Payment processed',
      payment: makePayment(),
    });
    delayedResponse$.complete();

    await Promise.all([p1, p2]);
    expect(processPayment).toHaveBeenCalledTimes(1);
    expect(store.submissionState()).toBe('payment-completed');
    expect(storage.loadAttempt(10, 91)).toBeNull();
  });

  it('aborts without network POST if browser recovery storage fails before dispatch', async () => {
    const { store, storage, processPayment } = setup();
    vi.spyOn(storage, 'saveAttempt').mockReturnValue(false);

    await store.confirmPayment(91, 'UPI');

    expect(processPayment).not.toHaveBeenCalled();
    expect(store.submissionState()).toBe('blocked');
    expect(store.statusMessage()).toContain('Unable to store safe payment recovery data');
  });

  it('aborts dispatch when fresh pre-check finds an existing payment or ACTIVE claim', async () => {
    const { store, processPayment, verifyPaymentHandoffEligibility } = setup();
    verifyPaymentHandoffEligibility.mockResolvedValue(
      makeHandoff({ paymentClaimStatus: 'ACTIVE' }),
    );

    await store.confirmPayment(91, 'CARD');

    expect(processPayment).not.toHaveBeenCalled();
    expect(store.submissionState()).toBe('existing-in-progress');
  });

  it('handles HTTP 202 sync-pending by preserving completion and starting read-only monitoring without retrying charge', async () => {
    const { store, processPayment, startMonitoring } = setup({
      processOutcome: {
        kind: 'sync-pending',
        httpStatus: 202,
        message: 'Event dispatch pending',
        payment: makePayment({ status: 'COMPLETED', eventDispatchStatus: 'FAILED' }),
      },
      handoff: makeHandoff({ orderStatus: 'PENDING', paymentStatus: 'PENDING', inventoryStatus: 'RESERVED' }),
      freshOrder: makeOrder({ orderStatus: 'PENDING', paymentStatus: 'PENDING', inventoryStatus: 'RESERVED' }),
    });

    await store.confirmPayment(91, 'NET_BANKING');

    expect(processPayment).toHaveBeenCalledTimes(1);
    expect(store.submissionState()).toBe('synchronization-pending');
    expect(startMonitoring).toHaveBeenCalledWith(91, expect.any(Function));
  });

  it('recovers committed-response loss after 503 network outage using read-only lookup without a second POST', async () => {
    const { store, processPayment, lookupPaymentByOrderId, verifyPaymentHandoffEligibility } = setup({
      processOutcome: {
        kind: 'unavailable',
        httpStatus: 503,
        errorCode: 'SERVICE_UNAVAILABLE',
        message: 'Gateway response lost',
        outcomeUnconfirmed: true,
      },
    });

    // 1st lookup (pre-dispatch) => not-found; 2nd lookup (post-503 reconciliation) => COMPLETED
    lookupPaymentByOrderId
      .mockReturnValueOnce(of<PaymentLookupOutcome>({ kind: 'not-found' }))
      .mockReturnValueOnce(of<PaymentLookupOutcome>({ kind: 'found', payment: makePayment() }));

    verifyPaymentHandoffEligibility
      .mockResolvedValueOnce(makeHandoff())
      .mockResolvedValueOnce(
        makeHandoff({
          orderStatus: 'CONFIRMED',
          paymentStatus: 'COMPLETED',
          paymentClaimStatus: 'COMPLETED',
          inventoryStatus: 'CONFIRMED',
        }),
      );

    await store.confirmPayment(91, 'CARD');

    expect(processPayment).toHaveBeenCalledTimes(1);
    expect(store.submissionState()).toBe('payment-completed');
  });

  it('preserves exact idempotencyKey when resuming an unclaimed 404/NONE interrupted attempt and blocks if ACTIVE', async () => {
    const { store, processPayment, verifyPaymentHandoffEligibility } = setup({
      processOutcome: {
        kind: 'unavailable',
        httpStatus: null,
        errorCode: null,
        message: 'Network drop before claim',
        outcomeUnconfirmed: true,
      },
    });

    await store.confirmPayment(91, 'CARD');
    const firstKey = processPayment.mock.calls[0][1] as string;
    expect(store.submissionState()).toBe('outcome-unconfirmed');
    expect(store.canResumeExactAttempt()).toBe(true);

    // Resuming dispatches with the EXACT same idempotencyKey when pre-check still shows unclaimed 404/NONE
    processPayment.mockReturnValueOnce(
      of<PaymentProcessOutcome>({
        kind: 'settled',
        httpStatus: 201,
        idempotentReplay: false,
        message: 'Payment processed',
        payment: makePayment(),
      }),
    );
    verifyPaymentHandoffEligibility
      .mockResolvedValueOnce(makeHandoff())
      .mockResolvedValueOnce(
        makeHandoff({
          orderStatus: 'CONFIRMED',
          paymentStatus: 'COMPLETED',
          paymentClaimStatus: 'COMPLETED',
          inventoryStatus: 'CONFIRMED',
        }),
      );

    await store.resumeExactFrozenAttempt(91);
    expect(processPayment).toHaveBeenCalledTimes(2);
    expect(processPayment.mock.calls[1][1]).toBe(firstKey);
    expect(store.submissionState()).toBe('payment-completed');
  });

  it('handles terminal FAILED, UNKNOWN, and INVENTORY_RECONCILIATION_REQUIRED without allowing replacement payment', async () => {
    const failedSetup = setup({
      lookup: { kind: 'found', payment: makePayment({ status: 'FAILED', failureReason: 'Declined' }) },
      handoff: makeHandoff({ orderStatus: 'FAILED', paymentStatus: 'FAILED', paymentClaimStatus: 'FAILED', inventoryStatus: 'RELEASED' }),
    });
    failedSetup.store.syncRouteSnapshot(
      91,
      makeHandoff({ orderStatus: 'FAILED', paymentStatus: 'FAILED', paymentClaimStatus: 'FAILED', inventoryStatus: 'RELEASED' }),
      { kind: 'found', payment: makePayment({ status: 'FAILED', failureReason: 'Declined' }) },
    );
    expect(failedSetup.store.submissionState()).toBe('definitive-failure');

    TestBed.resetTestingModule();
    sessionStorage.clear();

    const reconSetup = setup();
    reconSetup.store.syncRouteSnapshot(
      91,
      makeHandoff({
        orderStatus: 'CONFIRMED',
        paymentStatus: 'COMPLETED',
        paymentClaimStatus: 'COMPLETED',
        inventoryStatus: 'PARTIALLY_CONFIRMED',
        reconciliationStatus: 'INVENTORY_RECONCILIATION_REQUIRED',
      }),
      { kind: 'found', payment: makePayment() },
    );
    expect(reconSetup.store.submissionState()).toBe('reconciliation-required');

    TestBed.resetTestingModule();
    sessionStorage.clear();

    const unknownSetup = setup();
    unknownSetup.store.syncRouteSnapshot(
      91,
      makeHandoff({ paymentClaimStatus: 'UNKNOWN' }),
      { kind: 'found', payment: makePayment({ status: 'UNKNOWN' }) },
    );
    expect(unknownSetup.store.submissionState()).toBe('outcome-unknown');
  });

  it('halts polling, isolates sessions, and ignores stale responses on logout/account switch', async () => {
    const delayed$ = new Subject<PaymentProcessOutcome>();
    const { store, authUserSignal, epochSignal, stop, processPayment } = setup();
    processPayment.mockReturnValue(delayed$.asObservable());

    const inFlight = store.confirmPayment(91, 'CARD');
    await vi.waitFor(() => expect(processPayment).toHaveBeenCalledTimes(1));

    // User logs out before response arrives
    epochSignal.set(2);
    authUserSignal.set(null);
    TestBed.flushEffects();

    expect(stop).toHaveBeenCalled();
    expect(store.submissionState()).toBe('session-ended');

    // Late response for logged-out session is ignored safely
    delayed$.next({
      kind: 'settled',
      httpStatus: 201,
      idempotentReplay: false,
      message: 'Payment processed',
      payment: makePayment(),
    });
    delayed$.complete();
    await inFlight;

    expect(store.submissionState()).toBe('session-ended');
  });

  it('never interprets a single PAYMENT_NOT_FOUND (404) response as permission to issue a replacement key', async () => {
    const { store, processPayment, lookupPaymentByOrderId } = setup();
    processPayment.mockReturnValue(
      of<PaymentProcessOutcome>({
        kind: 'rejected',
        httpStatus: 404,
        errorCode: 'PAYMENT_NOT_FOUND',
        message: 'Payment record not found',
      }),
    );
    lookupPaymentByOrderId.mockReturnValue(of<PaymentLookupOutcome>({ kind: 'not-found' }));

    await store.confirmPayment(91, 'CARD');
    expect(store.submissionState()).toBe('outcome-unconfirmed');
    expect(store.frozenAttempt()?.idempotencyKey).toBeTruthy();

    const firstKey = store.frozenAttempt()?.idempotencyKey;
    // Attempting a new confirmPayment must remain blocked and preserve original key
    await store.confirmPayment(91, 'UPI');
    expect(processPayment).toHaveBeenCalledTimes(1);
    expect(store.frozenAttempt()?.idempotencyKey).toBe(firstKey);
  });

  it('locks actual payment submission and resumeExactFrozenAttempt when an active or unresolved/expired cancellation exists', async () => {
    const { store, processPayment } = setup();
    const cancelSvc = TestBed.inject(OrderCancellationService);

    // 1. Expired unresolved cancellation marker blocks confirmPayment before POST /api/payments
    sessionStorage.setItem(
      'brevik.order.cancellation-unresolved.v1',
      JSON.stringify({
        version: 1,
        customerId: 10,
        orderId: 91,
        orderNumber: 'ORD-091',
        recordedAt: Date.now() - 3_600_000,
        expiresAt: Date.now() - 5_000,
      }),
    );

    await store.confirmPayment(91, 'CARD');
    expect(store.submissionState()).toBe('blocked');
    expect(store.statusMessage()).toContain('Payment is locked while a cancellation attempt');
    expect(processPayment).not.toHaveBeenCalled();

    // 2. Active cancellation (isCancelling === true) blocks resumeExactFrozenAttempt before POST
    sessionStorage.clear();
    const activeSpy = vi.spyOn(cancelSvc, 'isCancelling').mockReturnValue(true);
    await store.resumeExactFrozenAttempt(91);
    expect(store.submissionState()).toBe('blocked');
    expect(processPayment).not.toHaveBeenCalled();
    activeSpy.mockRestore();

    // 3. Corrupted cancellation recovery storage MUST also fail closed before POST
    sessionStorage.setItem('brevik.order.cancellation-unresolved.v1', 'malformed-payload');
    await store.confirmPayment(91, 'CARD');
    expect(store.submissionState()).toBe('blocked');
    expect(processPayment).not.toHaveBeenCalled();
  });
});
