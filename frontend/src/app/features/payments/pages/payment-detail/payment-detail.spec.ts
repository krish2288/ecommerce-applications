import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { OrderApiService } from '../../../orders/data/order-api.service';
import { OrderDto } from '../../../orders/data/order.model';
import { PaymentApiService } from '../../data/payment-api.service';
import { PaymentDto, PaymentRefundDto } from '../../data/payment.model';
import { PaymentDetailPage } from './payment-detail';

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

describe('PaymentDetailPage', () => {
  function setup(mocks: {
    getPaymentById: ReturnType<typeof vi.fn>;
    getPaymentRefunds?: ReturnType<typeof vi.fn>;
    getOrderById?: ReturnType<typeof vi.fn>;
  }) {
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'account/payments', component: PaymentDetailPage },
          { path: 'account/payments/:id', component: PaymentDetailPage },
          { path: 'account/orders/:id', component: PaymentDetailPage },
          { path: 'orders/:orderId/confirmation', component: PaymentDetailPage },
          { path: 'checkout/payment/:orderId', component: PaymentDetailPage },
        ]),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => userSig() !== null),
            sessionEpoch: () => 1,
            user: userSig.asReadonly(),
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            getPaymentById: mocks.getPaymentById,
            getPaymentRefunds: mocks.getPaymentRefunds ?? vi.fn().mockReturnValue(of([])),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getOrderById: mocks.getOrderById ?? vi.fn().mockReturnValue(of(makeOrder())),
          },
        },
      ],
    });
  }

  it('renders transaction ledger, refund records, linked order details, and eligible receipt link', async () => {
    const refund: PaymentRefundDto = {
      id: 7,
      refundReference: 'RFND-AAA111',
      paymentId: 50,
      orderId: 91,
      amount: 40,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Customer requested partial return',
      gatewayRefundId: 'SIM-RFND-1',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-13T13:00:00Z',
    };
    const payment = makePayment({
      status: 'PARTIALLY_REFUNDED',
      amount: 118,
      refundedAmount: 40,
      refundableBalance: 78,
      refunds: [refund],
    });

    setup({
      getPaymentById: vi.fn().mockReturnValue(of(payment)),
      getPaymentRefunds: vi.fn().mockReturnValue(of([refund])),
      getOrderById: vi.fn().mockReturnValue(of(makeOrder())),
    });

    const harness = await RouterTestingHarness.create('/account/payments/50');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('PAY-12345678');
    expect(el.textContent).toContain('ORD-2026-0091');
    expect(el.textContent).toContain('TXN-AAA111');
    expect(el.textContent).toContain('RFND-AAA111');
    expect(el.textContent).toContain('$40.00');
    expect(el.textContent).toContain('$78.00');
    expect(el.textContent).toContain('Refund-adjusted simulated receipt is available showing verified partial refund totals.');
    expect(el.querySelector('a[href="/orders/91/confirmation"]')?.textContent).toContain('View Refund-Adjusted Receipt');
    expect(el.querySelector('a[href="/account/orders/91"]')).not.toBeNull();
    expect(el.textContent).not.toMatch(/Issue Refund|Retry Payment/i);
  });

  it('renders invalid-id and 404 not-found states cleanly', async () => {
    const getPaymentById = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'NOT_FOUND',
            status: 404,
            errorCode: 'PAYMENT_NOT_FOUND',
            message: 'Payment not found',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/api/payments/999',
            isNetworkError: false,
          }),
      ),
    );
    setup({ getPaymentById });

    const invalidHarness = await RouterTestingHarness.create('/account/payments/bad-id');
    invalidHarness.fixture.detectChanges();
    await invalidHarness.fixture.whenStable();
    invalidHarness.fixture.detectChanges();
    expect((invalidHarness.fixture.nativeElement as HTMLElement).textContent).toContain(
      'Invalid payment identifier',
    );
    expect(getPaymentById).not.toHaveBeenCalled();

    await invalidHarness.navigateByUrl('/account/payments/999');
    invalidHarness.fixture.detectChanges();
    await invalidHarness.fixture.whenStable();
    invalidHarness.fixture.detectChanges();
    expect((invalidHarness.fixture.nativeElement as HTMLElement).textContent).toContain(
      'Payment record not found',
    );
  });
});
