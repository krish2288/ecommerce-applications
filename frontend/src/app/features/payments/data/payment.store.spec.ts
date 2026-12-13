import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import {
  AuthoritativeOrderView,
  PaymentHandoffCheckResult,
} from '../../checkout/data/order-submission.model';
import { OrderSubmissionStore } from '../../checkout/data/order-submission.store';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderCancellationService } from '../../orders/data/order-cancellation.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import { PaymentLookupOutcome } from './payment.model';
import { PaymentStore } from './payment.store';

function makeOrder(id: number, customerId = 10): OrderDto {
  return {
    id,
    orderNumber: `ORD-${id}`,
    customerId,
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
    items: [],
    createdAt: '2026-12-13T12:00:00Z',
  };
}

function makeView(order: OrderDto): AuthoritativeOrderView {
  return {
    order,
    comparison: null,
    comparisonMissing: false,
    baselineReviewConfirmed: true,
    paymentEligibility: { eligible: true, blockingReason: null },
    amountChangeAcknowledged: false,
    pollingOutcome: 'terminal',
    reservationStatusMessage: null,
  };
}

describe('PaymentStore', () => {
  function setup(options?: {
    verifyFn?: ReturnType<typeof vi.fn>;
    lookupFn?: ReturnType<typeof vi.fn>;
  }) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const verifyPaymentHandoffEligibility =
      options?.verifyFn ??
      vi.fn().mockImplementation(async (orderId: number): Promise<PaymentHandoffCheckResult> => ({
        eligible: true,
        blockingReason: null,
        view: makeView(makeOrder(orderId)),
        errorStatus: null,
      }));

    const lookupPaymentByOrderId =
      options?.lookupFn ??
      vi.fn().mockReturnValue(of<PaymentLookupOutcome>({ kind: 'not-found' }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: OrderSubmissionStore,
          useValue: { verifyPaymentHandoffEligibility },
        },
        {
          provide: PaymentApiService,
          useValue: { lookupPaymentByOrderId },
        },
        {
          provide: OrderApiService,
          useValue: { getOrderById: vi.fn(), cancelOrder: vi.fn() },
        },
      ],
    });

    const store = TestBed.inject(PaymentStore);
    TestBed.flushEffects();
    return {
      store,
      verifyPaymentHandoffEligibility,
      lookupPaymentByOrderId,
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('rejects malformed, zero, negative, fractional, and unsafe order IDs without issuing requests', () => {
    const { store, verifyPaymentHandoffEligibility } = setup();

    for (const invalid of [null, '', 'abc', '0', '-4', '1.5', '9007199254740993']) {
      store.loadOrderForPayment(invalid);
      expect(store.loadState()).toBe('invalid-id');
      expect(store.order()).toBeNull();
    }
    expect(verifyPaymentHandoffEligibility).not.toHaveBeenCalled();
  });

  it('cancels stale route responses on order ID switches and validates supported payment methods', async () => {
    const firstLookup$ = new Subject<PaymentLookupOutcome>();
    const lookupFn = vi
      .fn()
      .mockReturnValueOnce(firstLookup$.asObservable())
      .mockReturnValueOnce(of<PaymentLookupOutcome>({ kind: 'not-found' }));

    const { store, verifyPaymentHandoffEligibility } = setup({ lookupFn });

    store.loadOrderForPayment('51');
    await Promise.resolve();
    store.loadOrderForPayment('52');
    await Promise.resolve();
    await Promise.resolve();

    // Emit late response for order 51; must be ignored because revision moved to 52
    firstLookup$.next({ kind: 'unavailable', message: 'Stale error', status: 503 });
    firstLookup$.complete();

    expect(store.order()?.id).toBe(52);
    expect(store.loadState()).toBe('loaded');
    expect(store.gateState()?.kind).toBe('eligible-ready');
    expect(verifyPaymentHandoffEligibility).toHaveBeenCalledWith(52, {
      startReservationPolling: false,
    });

    // Only CARD, UPI, NET_BANKING allowed; CASH_ON_DELIVERY and arbitrary methods rejected
    expect(store.selectPaymentMethod('UPI')).toBe(true);
    expect(store.selectedMethod()).toBe('UPI');
    expect(store.selectPaymentMethod('CASH_ON_DELIVERY')).toBe(false);
    expect(store.selectPaymentMethod('CRYPTO')).toBe(false);
    expect(store.selectedMethod()).toBe('UPI');
  });

  it('clears state immediately on logout or customer change and supports read-only refresh', async () => {
    const { store, lookupPaymentByOrderId, isAuthSig, epochSig, userSig } = setup();

    store.loadOrderForPayment('75');
    await Promise.resolve();
    await Promise.resolve();
    expect(store.loadState()).toBe('loaded');
    expect(store.selectPaymentMethod('NET_BANKING')).toBe(true);

    store.refresh();
    await Promise.resolve();
    await Promise.resolve();
    expect(lookupPaymentByOrderId).toHaveBeenCalledTimes(2);

    // Account switch resets all order/payment state
    epochSig.set(2);
    userSig.set({
      userId: 99,
      email: 'other@brevik.test',
      firstName: 'Other',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();
    expect(store.order()).toBeNull();
    expect(store.loadState()).toBe('idle');
    expect(store.selectedMethod()).toBe('CARD');

    isAuthSig.set(false);
    userSig.set(null);
    TestBed.flushEffects();
    expect(store.gateState()).toBeNull();
  });

  it('locks direct payment route, method selection, and payment submission while an active or unresolved cancellation exists', async () => {
    const { store } = setup();
    const cancelSvc = TestBed.inject(OrderCancellationService);
    const spy = vi.spyOn(cancelSvc, 'hasUnresolvedCancellation').mockReturnValue(true);

    store.loadOrderForPayment('51');
    await Promise.resolve();
    await Promise.resolve();

    expect(store.loadState()).toBe('loaded');
    expect(store.gateState()?.kind).toBe('order-ineligible');
    expect(store.gateState()?.headline).toContain('Payment Locked');
    expect(store.methodSelectionLocked()).toBe(true);
    expect(store.canSubmitPayment()).toBe(false);
    expect(store.selectPaymentMethod('UPI')).toBe(false);

    spy.mockRestore();
  });

  it('never allows payment submission or method changes when navigated via Check Payment Status for active, unknown, failed, or completed payments', async () => {
    for (const status of ['INITIATED', 'PENDING', 'PROCESSING', 'UNKNOWN', 'FAILED', 'COMPLETED', 'PARTIALLY_REFUNDED'] as const) {
      TestBed.resetTestingModule();
      const { store } = setup({
        lookupFn: vi.fn().mockReturnValue(
          of<PaymentLookupOutcome>({
            kind: 'found',
            payment: {
              id: 50,
              paymentReference: 'PAY-CHECK-1',
              orderId: 51,
              customerId: 10,
              amount: 118,
              currency: 'USD',
              refundedAmount: status === 'PARTIALLY_REFUNDED' ? 20 : 0,
              refundableBalance: status === 'PARTIALLY_REFUNDED' ? 98 : 118,
              paymentMethod: 'CARD',
              status,
              gatewayTransactionId: null,
              simulated: true,
              provider: 'SIMULATED_GATEWAY',
              eventDispatchStatus: 'PENDING',
              eventError: null,
              transactionDate: null,
              failureReason: null,
              createdAt: '2026-12-13T12:00:00Z',
              transactions: [],
              refunds: [],
            },
          }),
        ),
      });

      store.loadOrderForPayment('51');
      await Promise.resolve();
      await Promise.resolve();

      expect(store.loadState()).toBe('loaded');
      expect(store.methodSelectionLocked()).toBe(true);
      expect(store.canSubmitPayment()).toBe(false);
    }
  });
});
