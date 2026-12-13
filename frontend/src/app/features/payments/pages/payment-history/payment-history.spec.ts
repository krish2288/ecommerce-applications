import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../../core/api/page-response.model';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { PaymentApiService } from '../../data/payment-api.service';
import { PaymentDto } from '../../data/payment.model';
import { PaymentHistoryPage } from './payment-history';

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

function makePage(
  content: readonly PaymentDto[],
  overrides: Partial<PageResponse<PaymentDto>> = {},
): PageResponse<PaymentDto> {
  return {
    content,
    number: 0,
    size: 10,
    totalElements: content.length,
    totalPages: content.length === 0 ? 0 : 1,
    first: true,
    last: true,
    empty: content.length === 0,
    ...overrides,
  };
}

describe('PaymentHistoryPage', () => {
  function setup(getMyPaymentsMock: ReturnType<typeof vi.fn>) {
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
          { path: 'account/payments', component: PaymentHistoryPage },
          { path: 'account/payments/:id', component: PaymentHistoryPage },
          { path: 'account/orders', component: PaymentHistoryPage },
          { path: 'account/orders/:id', component: PaymentHistoryPage },
          { path: 'orders/:orderId/confirmation', component: PaymentHistoryPage },
          { path: 'checkout/payment/:orderId', component: PaymentHistoryPage },
          { path: 'catalog', component: PaymentHistoryPage },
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
          useValue: { getMyPayments: getMyPaymentsMock },
        },
      ],
    });

    return { router: TestBed.inject(Router) };
  }

  it('renders payment cards with distinct statuses, refund balances, and read-only links (no mutations)', async () => {
    const getMyPayments = vi.fn().mockReturnValue(
      of(
        makePage(
          [
            makePayment({ id: 52, orderId: 93, paymentReference: 'PAY-SETTLED1', status: 'COMPLETED' }),
            makePayment({
              id: 51,
              orderId: 92,
              paymentReference: 'PAY-REFUND01',
              status: 'PARTIALLY_REFUNDED',
              amount: 100,
              refundedAmount: 30,
              refundableBalance: 70,
              refunds: [
                {
                  id: 1,
                  refundReference: 'RFND-51-1',
                  paymentId: 51,
                  orderId: 92,
                  amount: 30,
                  currency: 'USD',
                  status: 'COMPLETED',
                  reason: 'Partial return',
                  gatewayRefundId: 'SIM-RFND-51',
                  simulated: true,
                  failureReason: null,
                  createdAt: '2026-12-13T12:15:00Z',
                },
              ],
            }),
            makePayment({
              id: 50,
              orderId: 91,
              paymentReference: 'PAY-FAILED01',
              status: 'FAILED',
              transactionDate: null,
              failureReason: 'Simulated card declined',
            }),
          ],
          { totalElements: 3, totalPages: 1 },
        ),
      ),
    );
    setup(getMyPayments);

    const harness = await RouterTestingHarness.create('/account/payments');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('PAY-SETTLED1');
    expect(el.textContent).toContain('PAY-REFUND01');
    expect(el.textContent).toContain('PAY-FAILED01');
    expect(el.textContent).toContain('Settled');
    expect(el.textContent).toContain('Partially refunded');
    expect(el.textContent).toContain('Failed — not settled');
    expect(el.textContent).toContain('Remaining Refundable');
    expect(el.textContent).toContain('$70.00');
    expect(el.textContent).toContain('$0.00 (Not settled)');

    // No customer refund initiation or retry mutation controls
    expect(el.textContent).not.toMatch(/Issue Refund|Refund Now|Retry Payment/i);
    expect(el.querySelector('a[href="/orders/93/confirmation"]')).not.toBeNull();
    expect(el.querySelector('a[href="/orders/91/confirmation"]')).toBeNull();
  });

  it('renders empty state and 403 restricted state cleanly', async () => {
    const getMyPayments = vi
      .fn()
      .mockReturnValueOnce(of(makePage([])))
      .mockReturnValueOnce(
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
              path: '/api/payments/my',
              isNetworkError: false,
            }),
        ),
      );
    setup(getMyPayments);

    const harness = await RouterTestingHarness.create('/account/payments');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('No payment records yet');

    const refreshBtn = el.querySelector('.ph-page__actions button') as HTMLButtonElement;
    refreshBtn.click();
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    expect(el.textContent).toContain('Payment history access restricted');
  });
});
