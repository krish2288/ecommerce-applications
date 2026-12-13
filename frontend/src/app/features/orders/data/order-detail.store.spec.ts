import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  ReservationMonitorService,
  ReservationPollEvent,
} from '../../checkout/data/reservation-monitor.service';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { PaymentLookupOutcome } from '../../payments/data/payment.model';
import { OrderApiService } from './order-api.service';
import { OrderDetailStore } from './order-detail.store';
import { OrderDto } from './order.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 18,
    orderNumber: 'ORD-18',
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
    items: [],
    createdAt: '2026-12-13T10:00:00',
    ...overrides,
  };
}

describe('OrderDetailStore', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    getOrderById?: ReturnType<typeof vi.fn>;
    lookupPaymentByOrderId?: ReturnType<typeof vi.fn>;
    cancelOrder?: ReturnType<typeof vi.fn>;
  }) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Alpha',
      lastName: 'User',
      role: 'CUSTOMER',
    });

    const getOrderById = options?.getOrderById ?? vi.fn().mockReturnValue(of(makeOrder()));
    const lookupPaymentByOrderId =
      options?.lookupPaymentByOrderId ??
      vi.fn().mockReturnValue(of<PaymentLookupOutcome>({ kind: 'not-found' }));
    const cancelOrder =
      options?.cancelOrder ??
      vi.fn().mockReturnValue(
        of(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'PENDING' })),
      );
    const monitorStart = vi.fn();
    const monitorStop = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        OrderDetailStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getOrderById,
            getOrderItems: vi.fn().mockReturnValue(of([])),
            cancelOrder,
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            lookupPaymentByOrderId,
          },
        },
        {
          provide: ReservationMonitorService,
          useValue: {
            startMonitoring: monitorStart,
            stop: monitorStop,
          },
        },
      ],
    });

    return {
      store: TestBed.inject(OrderDetailStore),
      isAuthSig,
      epochSig,
      userSig,
      getOrderById,
      lookupPaymentByOrderId,
      cancelOrder,
      monitorStart,
      monitorStop,
    };
  }

  it('rejects invalid IDs cleanly, enforces customer ownership before payment lookup, and handles 404/unavailable payment', () => {
    const { store, getOrderById, lookupPaymentByOrderId } = setup();

    store.loadOrder('abc');
    expect(store.loadState()).toBe('invalid-id');
    expect(getOrderById).not.toHaveBeenCalled();

    // Ownership mismatch must reject before querying Payment Service
    getOrderById.mockReturnValueOnce(of(makeOrder({ customerId: 999 })));
    store.loadOrder('18');
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(store.order()).toBeNull();
    expect(lookupPaymentByOrderId).not.toHaveBeenCalled();

    // Missing order (404)
    getOrderById.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'NOT_FOUND',
            status: 404,
            errorCode: 'ORDER_NOT_FOUND',
            message: 'Order not found',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: null,
            isNetworkError: false,
          }),
      ),
    );
    store.loadOrder('404');
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(404);

    // Order loads while Payment Service returns unavailable: order remains viewable, cancel blocked!
    getOrderById.mockReturnValueOnce(of(makeOrder({ id: 22 })));
    lookupPaymentByOrderId.mockReturnValueOnce(
      of<PaymentLookupOutcome>({
        kind: 'unavailable',
        message: '503 Service Unavailable',
        status: 503,
      }),
    );
    store.loadOrder('22');
    expect(store.loadState()).toBe('loaded');
    expect(store.order()?.id).toBe(22);
    expect(store.cancellationEligibility().eligible).toBe(false);
    expect(store.cancellationEligibility().requiresLookupRefresh).toBe(true);
  });

  it('cancels stale route switches and wipes private order data on logout or account switch', () => {
    const firstOrder$ = new Subject<OrderDto>();
    const secondOrder = makeOrder({ id: 25, orderNumber: 'ORD-25' });
    const getOrderById = vi
      .fn()
      .mockReturnValueOnce(firstOrder$.asObservable())
      .mockReturnValueOnce(of(secondOrder));

    const { store, isAuthSig, userSig, epochSig, monitorStop } = setup({ getOrderById });

    store.loadOrder('18');
    expect(store.loadState()).toBe('loading');

    store.loadOrder('25');
    expect(store.order()?.id).toBe(25);

    // Late emission for order 18 must be ignored
    firstOrder$.next(makeOrder({ id: 18, orderNumber: 'ORD-18' }));
    firstOrder$.complete();
    expect(store.order()?.id).toBe(25);

    // Account switch or logout wipes state immediately
    TestBed.tick();
    userSig.set({
      userId: 11,
      email: 'beta@brevik.test',
      firstName: 'Beta',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    epochSig.set(2);
    TestBed.tick();
    expect(store.order()).toBeNull();
    expect(store.loadState()).toBe('idle');
    expect(monitorStop).toHaveBeenCalled();

    isAuthSig.set(false);
    userSig.set(null);
    TestBed.tick();
    expect(store.order()).toBeNull();
  });

  it('blocks cancel while inventoryStatus is PENDING, and starts bounded cancellation-release monitoring when cancelled order has PENDING release', async () => {
    const pollCallbacks: Array<(event: ReservationPollEvent) => void> = [];
    const pendingOrder = makeOrder({ id: 29, inventoryStatus: 'PENDING' });
    const reservedOrder = makeOrder({ id: 30, inventoryStatus: 'RESERVED' });
    const getOrderById = vi
      .fn()
      .mockReturnValueOnce(of(pendingOrder))
      .mockReturnValue(of(reservedOrder));
    const cancelOrder = vi.fn().mockReturnValue(
      of(makeOrder({ id: 30, orderStatus: 'CANCELLED', inventoryStatus: 'PENDING' })),
    );

    const { store, monitorStart } = setup({ getOrderById, cancelOrder });
    monitorStart.mockImplementation((_id: number, cb: (event: ReservationPollEvent) => void) => {
      pollCallbacks.push(cb);
    });

    store.loadOrder('29');
    expect(store.cancellationEligibility().eligible).toBe(false);

    store.loadOrder('30');
    expect(store.loadState()).toBe('loaded');
    expect(store.cancellationEligibility().eligible).toBe(true);

    // Preflight getOrderById sees RESERVED, post-cancel getOrderById sees CANCELLED + PENDING release
    getOrderById
      .mockReturnValueOnce(of(reservedOrder))
      .mockReturnValueOnce(
        of(makeOrder({ id: 30, orderStatus: 'CANCELLED', inventoryStatus: 'PENDING' })),
      );

    const outcome = await store.executeConfirmedCancellation();
    expect(outcome.ok).toBe(true);
    expect(outcome.state).toBe('cancelled-release-pending');
    expect(store.releasePollingActive()).toBe(true);
    expect(monitorStart).toHaveBeenCalledWith(
      30,
      expect.any(Function),
      expect.objectContaining({ mode: 'cancellation-release', maxPolls: 20 }),
    );

    pollCallbacks[0]?.({
      kind: 'order-updated',
      order: makeOrder({ id: 30, orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }),
      terminal: true,
    });

    expect(store.cancellationState()).toBe('cancelled-released');
    expect(store.releasePollingActive()).toBe(false);
  });

  it('blocks refresh while cancelling, retains read-only protection on non-cancelled GET and expired markers, and aborts on route switch during validation', async () => {
    const cancelSubject = new Subject<OrderDto>();
    const getOrderById = vi.fn().mockReturnValue(of(makeOrder({ id: 40 })));
    const cancelOrder = vi.fn().mockReturnValue(cancelSubject.asObservable());

    const { store } = setup({ getOrderById, cancelOrder });
    store.loadOrder('40');
    expect(store.loadState()).toBe('loaded');

    const initialCalls = getOrderById.mock.calls.length;
    const cancelPromise = store.executeConfirmedCancellation();
    expect(store.cancellationState()).toBe('cancelling');

    // Manual refresh during active cancellation execution is ignored cleanly
    store.refresh();
    expect(getOrderById.mock.calls.length).toBeLessThanOrEqual(initialCalls + 1);

    await vi.waitFor(() => expect(cancelOrder).toHaveBeenCalledTimes(1));

    // Simulate 503 unconfirmed response
    cancelSubject.error(
      new ApiError({
        kind: 'GATEWAY',
        status: 503,
        errorCode: 'SERVICE_UNAVAILABLE',
        message: 'Gateway timeout',
        fieldErrors: null,
        requestId: null,
        timestamp: null,
        path: null,
        isNetworkError: false,
      }),
    );
    const unconfirmedOutcome = await cancelPromise;
    expect(unconfirmedOutcome.state).toBe('cancellation-unconfirmed');

    // A single non-cancelled GET (PENDING) on refresh MUST NOT clear uncertainty or unlock payment
    getOrderById.mockReturnValue(of(makeOrder({ id: 40, orderStatus: 'PENDING' })));
    store.refresh();
    expect(store.cancellationState()).toBe('cancellation-unconfirmed');
    expect(store.paymentPresentation()?.canContinuePayment).toBe(false);
    expect(store.cancellationEligibility().eligible).toBe(false);

    // Even when local 30m marker expires, reload/refresh remains protected read-only until CANCELLED
    sessionStorage.setItem(
      'brevik.order.cancellation-unresolved.v1',
      JSON.stringify({
        version: 1,
        customerId: 10,
        orderId: 40,
        orderNumber: 'ORD-18',
        recordedAt: Date.now() - 3_600_000,
        expiresAt: Date.now() - 5_000,
      }),
    );
    store.refresh();
    expect(store.cancellationState()).toBe('cancellation-unconfirmed');
    expect(store.paymentPresentation()?.canContinuePayment).toBe(false);

    // Authoritative CANCELLED response clears uncertainty
    getOrderById.mockReturnValue(
      of(makeOrder({ id: 40, orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' })),
    );
    store.refresh();
    expect(store.cancellationState()).toBe('cancelled-released');

    // Route change during pre-dispatch validation aborts before PUT /cancel
    TestBed.resetTestingModule();
    sessionStorage.clear();
    const validationSubject = new Subject<OrderDto>();
    const cancelSpy = vi.fn();
    const getByIdSpy = vi
      .fn()
      .mockReturnValueOnce(of(makeOrder({ id: 41 })))
      .mockReturnValueOnce(validationSubject.asObservable())
      .mockReturnValueOnce(of(makeOrder({ id: 42 })));
    const switchSetup = setup({ getOrderById: getByIdSpy, cancelOrder: cancelSpy });
    switchSetup.store.loadOrder('41');
    const pendingCancel = switchSetup.store.executeConfirmedCancellation();
    switchSetup.store.loadOrder('42');
    validationSubject.next(makeOrder({ id: 41 }));
    validationSubject.complete();
    const switchedOutcome = await pendingCancel;
    expect(switchedOutcome.ok).toBe(false);
    expect(cancelSpy).not.toHaveBeenCalled();
  });
});
