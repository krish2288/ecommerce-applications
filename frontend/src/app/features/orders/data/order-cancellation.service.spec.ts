import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { PaymentLookupOutcome } from '../../payments/data/payment.model';
import { OrderApiService } from './order-api.service';
import { deriveCancelledOrderState, OrderCancellationService } from './order-cancellation.service';
import { OrderDto } from './order.model';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 77,
    orderNumber: 'ORD-CANC77',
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

describe('OrderCancellationService', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    getOrderById?: ReturnType<typeof vi.fn>;
    cancelOrder?: ReturnType<typeof vi.fn>;
    lookupPaymentByOrderId?: ReturnType<typeof vi.fn>;
  }) {
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Alpha',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    const isAuthSig = signal(true);
    const epochSig = signal(1);

    const getOrderById = options?.getOrderById ?? vi.fn().mockReturnValue(of(makeOrder()));
    const cancelOrder =
      options?.cancelOrder ??
      vi.fn().mockReturnValue(
        of(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' })),
      );
    const lookupPaymentByOrderId =
      options?.lookupPaymentByOrderId ??
      vi.fn().mockReturnValue(of<PaymentLookupOutcome>({ kind: 'not-found' }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        OrderCancellationService,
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
            cancelOrder,
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            lookupPaymentByOrderId,
          },
        },
      ],
    });

    return {
      service: TestBed.inject(OrderCancellationService),
      getOrderById,
      cancelOrder,
      lookupPaymentByOrderId,
    };
  }

  it('revalidates fresh order and payment status before dispatching one PUT /cancel and blocks duplicate clicks', async () => {
    const cancelSubject = new Subject<OrderDto>();
    const cancelOrder = vi.fn().mockReturnValue(cancelSubject.asObservable());
    const { service, getOrderById, lookupPaymentByOrderId } = setup({ cancelOrder });

    const first = service.executeUnpaidCancellation(77);
    const second = await service.executeUnpaidCancellation(77);
    expect(second.state).toBe('cancelling');
    expect(second.ok).toBe(false);

    await Promise.resolve();
    await Promise.resolve();
    expect(getOrderById).toHaveBeenCalledWith(77);
    expect(lookupPaymentByOrderId).toHaveBeenCalledWith(77);
    expect(cancelOrder).toHaveBeenCalledTimes(1);
    expect(cancelOrder).toHaveBeenCalledWith(77);

    cancelSubject.next(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }));
    cancelSubject.complete();

    const firstResult = await first;
    expect(firstResult.ok).toBe(true);
    expect(firstResult.state).toBe('cancelled-released');
    expect(service.hasUnresolvedCancellation(10, 77)).toBe(false);
  });

  it('rejects dispatch with zero PUT writes if fresh preflight discovers ACTIVE claim or completed payment', async () => {
    const cancelOrder = vi.fn();
    const getOrderById = vi
      .fn()
      .mockReturnValue(of(makeOrder({ paymentClaimStatus: 'ACTIVE' })));
    const { service } = setup({ getOrderById, cancelOrder });

    const result = await service.executeUnpaidCancellation(77);
    expect(result.ok).toBe(false);
    expect(result.state).toBe('blocked');
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it('enters cancellation-unconfirmed on HTTP 503 / response loss without retrying and reconciles HTTP 409 cleanly', async () => {
    const cancel503 = vi
      .fn()
      .mockReturnValue(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: 'SERVICE_UNAVAILABLE',
              message: 'Broker unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: null,
              isNetworkError: false,
            }),
        ),
      );
    const { service } = setup({ cancelOrder: cancel503 });

    const uncertain = await service.executeUnpaidCancellation(77);
    expect(uncertain.ok).toBe(false);
    expect(uncertain.state).toBe('cancellation-unconfirmed');
    expect(cancel503).toHaveBeenCalledTimes(1);
    expect(service.hasUnresolvedCancellation(10, 77)).toBe(true);

    // Conflict (409) reconciles authoritative read-only state without unresolved lock
    service.clearAllMarkers();
    const getOrderMock = vi
      .fn()
      .mockReturnValueOnce(of(makeOrder()))
      .mockReturnValueOnce(
        of(makeOrder({ orderStatus: 'CONFIRMED', paymentStatus: 'COMPLETED', paymentClaimStatus: 'COMPLETED' })),
      );
    const cancel409 = vi
      .fn()
      .mockReturnValue(
        throwError(
          () =>
            new ApiError({
              kind: 'CONFLICT',
              status: 409,
              errorCode: 'PAID_ORDER_CANNOT_BE_CANCELLED',
              message: 'Paid orders cannot be cancelled',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: null,
              isNetworkError: false,
            }),
        ),
      );
    TestBed.resetTestingModule();
    const secondSetup = setup({ getOrderById: getOrderMock, cancelOrder: cancel409 });
    const conflict = await secondSetup.service.executeUnpaidCancellation(77);
    expect(conflict.ok).toBe(false);
    expect(conflict.state).toBe('blocked');
    expect(conflict.order?.orderStatus).toBe('CONFIRMED');
    expect(secondSetup.service.hasUnresolvedCancellation(10, 77)).toBe(false);
  });

  it('fails closed before dispatching PUT /cancel if recovery persistence fails', async () => {
    const cancelOrder = vi.fn();
    const { service } = setup({ cancelOrder });
    const safeStorage = TestBed.inject(SafeStorage);
    vi.spyOn(safeStorage, 'setItem').mockReturnValue(false);

    const result = await service.executeUnpaidCancellation(77);
    expect(result.ok).toBe(false);
    expect(result.state).toBe('blocked');
    expect(result.message).toContain('Unable to store safe cancellation recovery data');
    expect(cancelOrder).not.toHaveBeenCalled();
  });

  it('preserves expired unresolved markers, keeps uncertainty on ambiguous 409, aborts on route switch, and distinguishes FAILED inventory from RELEASED', async () => {
    // Expired 30-minute marker must NOT authorize payment or repeat cancellation
    sessionStorage.setItem(
      'brevik.order.cancellation-unresolved.v1',
      JSON.stringify({
        version: 1,
        customerId: 10,
        orderId: 77,
        orderNumber: 'ORD-CANC77',
        recordedAt: Date.now() - 3_600_000,
        expiresAt: Date.now() - 10_000,
      }),
    );
    const { service } = setup();
    expect(service.hasUnresolvedCancellation(10, 77)).toBe(true);
    expect(service.isUnresolvedCancellationExpired(10, 77)).toBe(true);
    expect(sessionStorage.getItem('brevik.order.cancellation-unresolved.v1')).not.toBeNull();

    // Non-cancelled GET must NOT clear unresolved protection
    expect(service.reconcileWithAuthoritativeOrder(10, makeOrder({ orderStatus: 'PENDING' }))).toBe(
      false,
    );
    expect(service.hasUnresolvedCancellation(10, 77)).toBe(true);
    expect(service.reconcileWithAuthoritativeOrder(10, makeOrder({ orderStatus: 'CANCELLED' }))).toBe(
      true,
    );
    expect(service.hasUnresolvedCancellation(10, 77)).toBe(false);

    // FAILED inventory on cancelled order must not map to cancelled-released
    expect(
      deriveCancelledOrderState(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'FAILED' }))
        .state,
    ).toBe('cancelled-inventory-failed');
    expect(
      deriveCancelledOrderState(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }))
        .state,
    ).toBe('cancelled-released');

    // Route change during pre-dispatch check aborts cleanly without PUT /cancel or leaked marker
    TestBed.resetTestingModule();
    sessionStorage.clear();
    const orderSubject = new Subject<OrderDto>();
    const cancelSpy = vi.fn();
    let aborted = false;
    const abortSetup = setup({
      getOrderById: vi.fn().mockReturnValue(orderSubject.asObservable()),
      cancelOrder: cancelSpy,
    });
    const pendingAbort = abortSetup.service.executeUnpaidCancellation(77, {
      shouldAbort: () => aborted,
    });
    aborted = true;
    orderSubject.next(makeOrder());
    orderSubject.complete();
    const abortedResult = await pendingAbort;
    expect(abortedResult.ok).toBe(false);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(abortSetup.service.hasUnresolvedCancellation(10, 77)).toBe(false);

    // Ambiguous 409 (e.g. DATA_INTEGRITY_VIOLATION) preserves unresolved protection
    TestBed.resetTestingModule();
    sessionStorage.clear();
    const cancelGeneric409 = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'CONFLICT',
            status: 409,
            errorCode: 'DATA_INTEGRITY_VIOLATION',
            message: 'Constraint conflict',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: null,
            isNetworkError: false,
          }),
      ),
    );
    const genericSetup = setup({ cancelOrder: cancelGeneric409 });
    const genericResult = await genericSetup.service.executeUnpaidCancellation(77);
    expect(genericResult.state).toBe('cancellation-unconfirmed');
    expect(genericSetup.service.hasUnresolvedCancellation(10, 77)).toBe(true);

    // Malformed / corrupted recovery storage MUST fail closed and never silently unlock
    TestBed.resetTestingModule();
    sessionStorage.setItem('brevik.order.cancellation-unresolved.v1', '{corrupted-json');
    const cancelOnCorrupt = vi.fn();
    const corruptSetup = setup({ cancelOrder: cancelOnCorrupt });
    expect(corruptSetup.service.hasUnresolvedCancellation(10, 77)).toBe(true);
    expect(corruptSetup.service.isUnresolvedCancellationCorrupted(10, 77)).toBe(true);
    expect(sessionStorage.getItem('brevik.order.cancellation-unresolved.v1')).toBe('{corrupted-json');
    const corruptAttempt = await corruptSetup.service.executeUnpaidCancellation(77);
    expect(corruptAttempt.ok).toBe(false);
    expect(corruptAttempt.state).toBe('blocked');
    expect(cancelOnCorrupt).not.toHaveBeenCalled();

    // Schema-tampered marker (missing/invalid fields) also fails closed and MUST NOT be cleared by unrelated CANCELLED orders
    sessionStorage.setItem(
      'brevik.order.cancellation-unresolved.v1',
      JSON.stringify({ version: 1, customerId: 10, orderId: 77, recordedAt: 500, expiresAt: 100 }),
    );
    expect(corruptSetup.service.hasUnresolvedCancellation(10, 77)).toBe(true);
    expect(corruptSetup.service.isUnresolvedCancellationCorrupted(10, 77)).toBe(true);
    corruptSetup.service.reconcileWithAuthoritativeOrder(10, makeOrder({ id: 999, orderStatus: 'CANCELLED' }));
    expect(corruptSetup.service.isUnresolvedCancellationCorrupted(10, 77)).toBe(true);
    expect(corruptSetup.service.hasUnresolvedCancellation(10, 77)).toBe(true);
    corruptSetup.service.clearAllMarkers();
    expect(corruptSetup.service.hasUnresolvedCancellation(10, 77)).toBe(false);

    // Multi-order marker isolation: cancelling order 78 does NOT overwrite or clear unresolved order 77
    TestBed.resetTestingModule();
    sessionStorage.clear();
    const multiGet = vi.fn().mockImplementation(async (id: number) => makeOrder({ id }));
    const multiSetup = setup({
      getOrderById: vi.fn((id: number) => of(makeOrder({ id }))),
      cancelOrder: vi
        .fn()
        .mockReturnValueOnce(
          throwError(
            () =>
              new ApiError({
                kind: 'GATEWAY',
                status: 503,
                errorCode: 'SERVICE_UNAVAILABLE',
                message: 'Timeout',
                fieldErrors: null,
                requestId: null,
                timestamp: null,
                path: null,
                isNetworkError: false,
              }),
          ),
        )
        .mockReturnValueOnce(of(makeOrder({ id: 78, orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }))),
    });
    void multiGet;

    const r77 = await multiSetup.service.executeUnpaidCancellation(77);
    expect(r77.state).toBe('cancellation-unconfirmed');
    expect(multiSetup.service.hasUnresolvedCancellation(10, 77)).toBe(true);

    const r78 = await multiSetup.service.executeUnpaidCancellation(78);
    expect(r78.ok).toBe(true);
    expect(multiSetup.service.hasUnresolvedCancellation(10, 78)).toBe(false);
    expect(multiSetup.service.hasUnresolvedCancellation(10, 77)).toBe(true);
  });
});
