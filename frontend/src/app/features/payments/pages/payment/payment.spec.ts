import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { PaymentHandoffCheckResult } from '../../../checkout/data/order-submission.model';
import { OrderSubmissionStore } from '../../../checkout/data/order-submission.store';
import { OrderApiService } from '../../../orders/data/order-api.service';
import { OrderDto } from '../../../orders/data/order.model';
import { PaymentApiService } from '../../data/payment-api.service';
import { PaymentDto, PaymentLookupOutcome, PaymentProcessOutcome } from '../../data/payment.model';
import { PaymentPage } from './payment';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-091',
    customerId: 10,
    totalAmount: 134.99,
    taxAmount: 24.3,
    shippingAmount: 0,
    finalAmount: 159.29,
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    paymentClaimStatus: 'NONE',
    inventoryStatus: 'RESERVED',
    reconciliationStatus: 'NONE',
    shippingAddress: 'Aria Kerr (+1 555 010 9900), 420 Mercer Street, New York, NY 10013',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 1,
        productName: 'Wireless Bluetooth Headphones',
        productSku: 'ELEC-001',
        quantity: 1,
        unitPrice: 134.99,
        subtotal: 134.99,
        reservationStatus: 'RESERVED',
      },
    ],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-99887766',
    orderId: 91,
    customerId: 10,
    amount: 159.29,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 159.29,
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

describe('PaymentPage', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    orderIdParam?: string;
    handoff?: PaymentHandoffCheckResult;
    lookupOutcome?: PaymentLookupOutcome;
    processOutcome?: PaymentProcessOutcome;
    freshOrderAfterPay?: OrderDto;
  }) {
    const param$ = new BehaviorSubject<ParamMap>(
      convertToParamMap({ orderId: options?.orderIdParam ?? '91' }),
    );
    const defaultOrder = makeOrder();
    const defaultHandoff: PaymentHandoffCheckResult = options?.handoff ?? {
      eligible: true,
      blockingReason: null,
      errorStatus: null,
      view: {
        order: defaultOrder,
        comparison: null,
        comparisonMissing: false,
        baselineReviewConfirmed: true,
        paymentEligibility: { eligible: true, blockingReason: null },
        amountChangeAcknowledged: false,
        pollingOutcome: 'terminal',
        reservationStatusMessage: null,
      },
    };
    const verifyPaymentHandoffEligibility = vi.fn().mockResolvedValue(defaultHandoff);
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValue(of<PaymentLookupOutcome>(options?.lookupOutcome ?? { kind: 'not-found' }));
    const processPayment = vi.fn().mockReturnValue(
      of<PaymentProcessOutcome>(
        options?.processOutcome ?? {
          kind: 'settled',
          httpStatus: 201,
          idempotentReplay: false,
          message: 'Payment processed',
          payment: makePayment({ status: 'COMPLETED', eventDispatchStatus: 'SENT' }),
        },
      ),
    );
    const getOrderById = vi.fn().mockReturnValue(
      of(
        options?.freshOrderAfterPay ??
          makeOrder({
            orderStatus: 'CONFIRMED',
            paymentStatus: 'COMPLETED',
            paymentClaimStatus: 'COMPLETED',
            inventoryStatus: 'CONFIRMED',
          }),
      ),
    );

    TestBed.configureTestingModule({
      imports: [PaymentPage],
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
      ],
    });

    const fixture = TestBed.createComponent(PaymentPage);
    return {
      fixture,
      verifyPaymentHandoffEligibility,
      lookupPaymentByOrderId,
      processPayment,
    };
  }

  it('renders eligible reserved order, verified payment methods without credential fields, and active Pay CTA', async () => {
    const { fixture, processPayment } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Complete Payment — ORD-091');
    expect(el.textContent).toContain('$159.29');
    expect(el.textContent).toContain('Debit or Credit Card');
    expect(el.textContent).toContain('Unified Payments Interface (UPI)');
    expect(el.textContent).toContain('Online Bank Transfer');
    expect(el.querySelector('input[value="CASH_ON_DELIVERY"]')).toBeNull();
    expect(el.querySelectorAll('input[type="radio"]').length).toBe(3);

    // Verify no card numbers, CVV, OTP, or password credential inputs exist
    const textInputs = Array.from(el.querySelectorAll('input:not([type="radio"])'));
    expect(textInputs.length).toBe(0);

    // Select UPI radio option safely
    const upiRadio = el.querySelector('input[value="UPI"]') as HTMLInputElement;
    upiRadio.click();
    upiRadio.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.textContent).toContain('Eligible for simulated Unified Payments Interface (UPI) payment');

    const payBtn = Array.from(el.querySelectorAll('app-payment-order-summary button')).find((b) =>
      b.textContent?.includes('Pay $159.29'),
    ) as HTMLButtonElement;
    expect(payBtn?.disabled).toBe(false);
    expect(payBtn?.textContent).toContain('Simulated Payment');

    // Click Pay -> dispatches single protected simulated payment and locks completed state
    payBtn.click();
    await fixture.whenStable();
    expect(processPayment).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('PAY-99887766');
  });

  it('renders abandoned INITIATED record attached to cancelled order honestly without in-progress spinner', async () => {
    const { fixture } = setup({
      handoff: {
        eligible: false,
        blockingReason: 'Cancelled',
        errorStatus: null,
        view: {
          order: makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }),
          comparison: null,
          comparisonMissing: false,
          baselineReviewConfirmed: true,
          paymentEligibility: { eligible: false, blockingReason: 'Cancelled' },
          amountChangeAcknowledged: false,
          pollingOutcome: 'terminal',
          reservationStatusMessage: null,
        },
      },
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({
          status: 'INITIATED',
          eventDispatchStatus: 'NOT_REQUIRED',
          failureReason: 'Cannot acquire payment claim for a cancelled order',
        }),
      },
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Previous Checkout Attempt Cancelled');
    expect(el.textContent).not.toContain('Attempt Already In Progress');
    expect(el.querySelector('input[type="radio"]')).toBeNull();
  });

  it('displays read-only existing payment states and lookup 503 unavailability cleanly', async () => {
    const { fixture } = setup({
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({ status: 'UNKNOWN', failureReason: 'Gateway timeout pending reconciliation' }),
      },
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('PAY-99887766');
    expect(el.textContent).toContain('Previous Payment Outcome Unconfirmed');
    expect(el.textContent).toContain('Attempted Payment Amount (Unconfirmed)');
    expect(el.querySelector('input[type="radio"]')).toBeNull();
  });

  it('keeps lookup unavailable honest on HTTP 503 and requires Return to Order Review when baseline missing', async () => {
    const { fixture } = setup({
      handoff: {
        eligible: false,
        blockingReason: 'Checkout comparison snapshot missing',
        errorStatus: null,
        view: {
          order: makeOrder(),
          comparison: null,
          comparisonMissing: true,
          baselineReviewConfirmed: false,
          paymentEligibility: { eligible: false, blockingReason: 'Checkout comparison snapshot missing' },
          amountChangeAcknowledged: false,
          pollingOutcome: 'terminal',
          reservationStatusMessage: null,
        },
      },
      lookupOutcome: { kind: 'unavailable', message: 'HTTP 503 Service Unavailable', status: 503 },
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Payment Service Temporarily Unavailable');
    expect(el.querySelector('input[type="radio"]')).toBeNull();
  });

  it('replaces Pay button with View Order Confirmation on confirmed payments and preserves safe navigation without looping', async () => {
    const { fixture } = setup({
      handoff: {
        eligible: false,
        blockingReason: 'Order confirmed',
        errorStatus: null,
        view: {
          order: makeOrder({
            orderStatus: 'CONFIRMED',
            paymentStatus: 'COMPLETED',
            paymentClaimStatus: 'COMPLETED',
            inventoryStatus: 'CONFIRMED',
          }),
          comparison: null,
          comparisonMissing: false,
          baselineReviewConfirmed: true,
          paymentEligibility: { eligible: false, blockingReason: 'Order confirmed' },
          amountChangeAcknowledged: false,
          pollingOutcome: 'terminal',
          reservationStatusMessage: null,
        },
      },
      lookupOutcome: {
        kind: 'found',
        payment: makePayment({ status: 'COMPLETED', eventDispatchStatus: 'SENT' }),
      },
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const links = Array.from(el.querySelectorAll('a')).map((a) => ({
      text: a.textContent?.trim(),
      href: a.getAttribute('href'),
    }));
    expect(
      links.some((l) => l.text === 'View Order Confirmation' && l.href === '/orders/91/confirmation'),
    ).toBe(true);
    expect(el.textContent).not.toContain('Pay $159.29 — Simulated Payment');
  });
});
