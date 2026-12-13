import { DOCUMENT } from '@angular/common';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { PaymentApiService } from '../../../payments/data/payment-api.service';
import { PaymentDto, PaymentLookupOutcome } from '../../../payments/data/payment.model';
import { OrderApiService } from '../../data/order-api.service';
import { OrderDto } from '../../data/order.model';
import { OrderConfirmationPage } from './order-confirmation';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-091',
    customerId: 10,
    totalAmount: 249.98,
    taxAmount: 45,
    shippingAmount: 0,
    finalAmount: 294.98,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: 'Aria Kerr, 420 Mercer Street Suite 4B, New York, NY 10013',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 1,
        productName: 'Wireless Bluetooth Studio Headphones Edition',
        productSku: 'ELEC-001',
        quantity: 2,
        unitPrice: 124.99,
        subtotal: 249.98,
        reservationStatus: 'CONFIRMED',
      },
    ],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-CONF9988',
    orderId: 91,
    customerId: 10,
    amount: 294.98,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 294.98,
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

describe('OrderConfirmationPage', () => {
  function setup(options?: {
    orderIdParam?: string;
    order?: OrderDto;
    lookupOutcome?: PaymentLookupOutcome;
  }) {
    const param$ = new BehaviorSubject<ParamMap>(
      convertToParamMap({ orderId: options?.orderIdParam ?? '91' }),
    );
    const getOrderById = vi.fn().mockReturnValue(of(options?.order ?? makeOrder()));
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValue(
        of<PaymentLookupOutcome>(
          options?.lookupOutcome ?? { kind: 'found', payment: makePayment() },
        ),
      );
    const printSpy = vi.fn();

    TestBed.configureTestingModule({
      imports: [OrderConfirmationPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: param$.asObservable() } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: signal<AuthUser | null>({
              userId: 10,
              email: 'aria@brevik.test',
              firstName: 'Aria',
              lastName: 'Kerr',
              role: 'CUSTOMER',
            }).asReadonly(),
          },
        },
        { provide: OrderApiService, useValue: { getOrderById, getOrderItems: vi.fn() } },
        { provide: PaymentApiService, useValue: { lookupPaymentByOrderId } },
      ],
    });

    const doc = TestBed.inject(DOCUMENT);
    const viewSpy = doc.defaultView ? vi.spyOn(doc.defaultView, 'print').mockImplementation(printSpy) : null;

    const fixture = TestBed.createComponent(OrderConfirmationPage);
    return { fixture, printSpy, viewSpy, getOrderById, lookupPaymentByOrderId };
  }

  it('renders confirmed hero, authoritative receipt, and invokes native browser print without raw keys or credential fields', async () => {
    const { fixture, printSpy, viewSpy } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Thank you for your order.');
    expect(el.textContent).toContain('ORD-091');
    expect(el.textContent).toContain('PAY-CONF9988');
    expect(el.textContent).toContain('Simulated Payment Receipt — No real money charged.');
    expect(el.textContent).toContain('$294.98');
    expect(el.textContent).toContain('420 Mercer Street Suite 4B');
    expect(el.querySelectorAll('input').length).toBe(0);
    expect(el.innerHTML).not.toContain('idempotencyKey');

    const doneSteps = el.querySelectorAll('.checkout-progress__step--done');
    expect(doneSteps.length).toBe(4);

    const printBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Print / Save Receipt as PDF'),
    ) as HTMLButtonElement;
    expect(printBtn).toBeTruthy();
    printBtn.click();
    expect(printSpy).toHaveBeenCalledTimes(1);

    viewSpy?.mockRestore();
  });

  it('never issues a receipt or marks payment/confirmation steps done for FAILED or UNKNOWN payments, and separates attempted from settled amounts', async () => {
    const failed = setup({
      order: makeOrder({
        orderStatus: 'FAILED',
        paymentStatus: 'FAILED',
        paymentClaimStatus: 'FAILED',
        inventoryStatus: 'RELEASED',
      }),
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({ status: 'FAILED', eventDispatchStatus: 'SENT' }),
      },
    });
    await failed.fixture.whenStable();
    const failedEl = failed.fixture.nativeElement as HTMLElement;
    expect(failedEl.querySelector('app-payment-receipt')).toBeNull();
    expect(failedEl.textContent).toContain('Payment did not succeed');
    expect(failedEl.textContent).toContain('Order Items');
    expect(failedEl.textContent).not.toContain('Purchased Items');
    expect(failedEl.textContent).toContain('Attempted Payment Amount');
    expect(failedEl.textContent).toContain('$0.00');
    expect(failedEl.textContent).not.toContain('Simulated Payment Recorded');
    expect(failedEl.querySelectorAll('.checkout-progress__step--done').length).toBe(2);
    expect(failedEl.querySelectorAll('.checkout-progress__step--failed').length).toBe(1);

    TestBed.resetTestingModule();

    const unknown = setup({
      order: makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'UNKNOWN',
        inventoryStatus: 'RESERVED',
      }),
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({ status: 'UNKNOWN', eventDispatchStatus: 'NOT_REQUIRED' }),
      },
    });
    await unknown.fixture.whenStable();
    const unknownEl = unknown.fixture.nativeElement as HTMLElement;
    expect(unknownEl.querySelector('app-payment-receipt')).toBeNull();
    expect(unknownEl.textContent).toContain('Previous payment outcome is unconfirmed');
    expect(unknownEl.textContent).toContain('Order Items');
    expect(unknownEl.textContent).not.toContain('Purchased Items');
    expect(unknownEl.textContent).toContain('Attempted Payment (Unconfirmed)');
    expect(unknownEl.querySelectorAll('.checkout-progress__step--done').length).toBe(2);
    expect(unknownEl.querySelectorAll('.checkout-progress__step--warning').length).toBe(1);
  });

  it('displays sync-pending payment message without Awaiting Payment contradiction and never falls back to order.createdAt on receipt', async () => {
    const syncPending = setup({
      order: makeOrder({
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'COMPLETED',
        inventoryStatus: 'RESERVED',
        createdAt: '2026-12-01T08:00:00Z',
      }),
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({
          status: 'COMPLETED',
          eventDispatchStatus: 'PENDING',
          transactionDate: null,
          createdAt: '2026-12-13T12:04:00Z',
        }),
      },
    });
    await syncPending.fixture.whenStable();

    const el = syncPending.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Purchased Items');
    expect(el.textContent).toContain('Payment recorded — order synchronization pending');
    expect(el.textContent).not.toContain('Awaiting Payment');

    const receiptText = el.querySelector('app-payment-receipt')?.textContent ?? '';
    expect(receiptText).toContain('Unavailable');
    expect(receiptText).toContain('Payment Record Created');
    expect(receiptText).not.toContain('Dec 1, 2026');
  });

  it('never claims stock is already released when failed payment inventoryStatus is still RESERVED', async () => {
    const pendingRelease = setup({
      order: makeOrder({
        orderStatus: 'FAILED',
        paymentStatus: 'FAILED',
        paymentClaimStatus: 'FAILED',
        inventoryStatus: 'RESERVED',
      }),
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({ status: 'FAILED', eventDispatchStatus: 'SENT' }),
      },
    });
    await pendingRelease.fixture.whenStable();

    const el = pendingRelease.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('inventory has not yet been confirmed as released');
    expect(el.textContent).not.toContain('reserved inventory has been released');
  });
});
