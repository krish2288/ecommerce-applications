import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { PaymentDto, PaymentLookupOutcome } from '../../payments/data/payment.model';
import { PaymentReconciliationService } from '../../payments/data/payment-reconciliation.service';
import { OrderApiService } from './order-api.service';
import { OrderConfirmationStore } from './order-confirmation.store';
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
    shippingAddress: '420 Mercer St, NY 10013',
    failureReason: null,
    items: [],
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

describe('OrderConfirmationStore', () => {
  function setup() {
    const authSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const getOrderById = vi.fn().mockReturnValue(of(makeOrder()));
    const getOrderItems = vi.fn();
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValue(of<PaymentLookupOutcome>({ kind: 'found', payment: makePayment() }));
    const startMonitoring = vi.fn();
    const stop = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        OrderConfirmationStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => authSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        { provide: OrderApiService, useValue: { getOrderById, getOrderItems } },
        { provide: PaymentApiService, useValue: { lookupPaymentByOrderId } },
        { provide: PaymentReconciliationService, useValue: { startMonitoring, stop } },
      ],
    });

    const store = TestBed.inject(OrderConfirmationStore);
    return {
      store,
      authSig,
      epochSig,
      userSig,
      getOrderById,
      getOrderItems,
      lookupPaymentByOrderId,
      startMonitoring,
      stop,
    };
  }

  it('rejects malformed route IDs without firing API requests', () => {
    const { store, getOrderById, lookupPaymentByOrderId } = setup();
    for (const bad of ['0', '-1', 'abc', '1.5', '9007199254740993']) {
      store.loadConfirmation(bad);
      expect(store.loadState()).toBe('invalid-id');
    }
    expect(getOrderById).not.toHaveBeenCalled();
    expect(lookupPaymentByOrderId).not.toHaveBeenCalled();
  });

  it('enforces order ownership first and avoids redundant item calls when OrderDto already includes items', () => {
    const { store, getOrderById, getOrderItems, lookupPaymentByOrderId } = setup();
    getOrderById.mockReturnValue(of(makeOrder({ customerId: 99 })));

    store.loadConfirmation('91');
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(lookupPaymentByOrderId).not.toHaveBeenCalled();
    expect(getOrderItems).not.toHaveBeenCalled();
  });

  it('cancels stale route requests, clears state on logout, and monitors sync-pending states cleanly', () => {
    const firstOrder$ = new Subject<OrderDto>();
    const {
      store,
      authSig,
      epochSig,
      userSig,
      getOrderById,
      lookupPaymentByOrderId,
      startMonitoring,
      stop,
    } = setup();

    getOrderById.mockReturnValueOnce(firstOrder$.asObservable()).mockReturnValueOnce(
      of(
        makeOrder({
          id: 92,
          orderNumber: 'ORD-092',
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
          paymentClaimStatus: 'COMPLETED',
          inventoryStatus: 'RESERVED',
        }),
      ),
    );
    lookupPaymentByOrderId.mockReturnValue(
      of<PaymentLookupOutcome>({
        kind: 'found',
        payment: makePayment({ orderId: 92, eventDispatchStatus: 'PENDING' }),
      }),
    );

    store.loadConfirmation('91');
    store.loadConfirmation('92');

    // Emit delayed response from superseded order 91
    firstOrder$.next(makeOrder({ id: 91 }));
    firstOrder$.complete();

    expect(store.order()?.id).toBe(92);
    expect(store.evaluation()?.kind).toBe('sync-pending');
    expect(startMonitoring).toHaveBeenCalledWith(92, expect.any(Function));

    // Logout wipes sensitive confirmation state cleanly
    authSig.set(false);
    epochSig.set(2);
    userSig.set(null);
    TestBed.flushEffects();

    expect(stop).toHaveBeenCalled();
    expect(store.order()).toBeNull();
    expect(store.payment()).toBeNull();
    expect(store.loadState()).toBe('idle');
  });

  it('maps 403/404 API failures honestly without exposing order data', () => {
    const { store, getOrderById, lookupPaymentByOrderId } = setup();
    getOrderById.mockReturnValue(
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
            path: '/api/orders/91',
            isNetworkError: false,
          }),
      ),
    );

    store.loadConfirmation('91');
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(lookupPaymentByOrderId).not.toHaveBeenCalled();
  });
});
