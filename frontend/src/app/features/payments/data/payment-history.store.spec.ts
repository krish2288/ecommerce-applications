import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { PaymentApiService } from './payment-api.service';
import { PaymentHistoryStore } from './payment-history.store';
import { PaymentDto } from './payment.model';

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

describe('PaymentHistoryStore', () => {
  function setup(getMyPaymentsMock: ReturnType<typeof vi.fn>) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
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
        PaymentHistoryStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: PaymentApiService,
          useValue: { getMyPayments: getMyPaymentsMock },
        },
      ],
    });

    return {
      store: TestBed.inject(PaymentHistoryStore),
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('loads paginated payments, maps status/monetary views, and handles empty state', () => {
    const getMyPayments = vi
      .fn()
      .mockReturnValueOnce(
        of(
          makePage(
            [
              makePayment({ id: 51, orderId: 92, paymentReference: 'PAY-51000001' }),
              makePayment({
                id: 50,
                orderId: 91,
                paymentReference: 'PAY-50000002',
                status: 'PARTIALLY_REFUNDED',
                amount: 100,
                refundedAmount: 25,
                refundableBalance: 75,
              }),
            ],
            { totalElements: 2, totalPages: 1 },
          ),
        ),
      )
      .mockReturnValueOnce(of(makePage([])));

    const { store } = setup(getMyPayments);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('loaded');
    expect(store.cards().length).toBe(2);
    expect(store.cards()[0].statusBadge.label).toBe('Settled');
    expect(store.cards()[1].statusBadge.label).toBe('Partially refunded');
    expect(store.cards()[1].monetary.refundableBalance).toBe(75);

    store.loadPage({ page: 0, size: 20 });
    expect(store.loadState()).toBe('empty');
    expect(store.cards()).toEqual([]);
  });

  it('recovers out-of-range pages to totalPages - 1', () => {
    const getMyPayments = vi.fn().mockReturnValueOnce(
      of(
        makePage([], {
          number: 5,
          size: 10,
          totalElements: 12,
          totalPages: 2,
          first: false,
          last: true,
          empty: true,
        }),
      ),
    );
    const { store } = setup(getMyPayments);

    store.loadPage({ page: 5, size: 10 });
    expect(store.outOfRangeTargetPage()).toBe(1);
    expect(store.loadState()).toBe('loading');
    store.clearOutOfRangeRedirect();
    expect(store.outOfRangeTargetPage()).toBeNull();
  });

  it('fails closed on cross-customer records, duplicates, impossible page sizes, malformed payloads, and monetary inconsistencies', () => {
    const getMyPayments = vi
      .fn()
      .mockReturnValueOnce(of(makePage([makePayment({ customerId: 999 })])))
      .mockReturnValueOnce(
        of(makePage([makePayment({ amount: 100, refundedAmount: 40, refundableBalance: 50 })])),
      )
      .mockReturnValueOnce(
        of(makePage([makePayment({ id: 50, paymentReference: 'PAY-1' }), makePayment({ id: 50, paymentReference: 'PAY-2' })])),
      )
      .mockReturnValueOnce(
        of(makePage([makePayment()], { totalElements: 0 })),
      )
      .mockReturnValueOnce(of({ content: 'bad' } as never));

    const { store } = setup(getMyPayments);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(store.cards()).toEqual([]);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');
    expect(store.cards()).toEqual([]);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');
    expect(store.cards()).toEqual([]);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');
  });

  it('clears private payment state on session switch and ignores stale in-flight responses', () => {
    const pendingPage$ = new Subject<PageResponse<PaymentDto>>();
    const getMyPayments = vi.fn().mockReturnValueOnce(pendingPage$);
    const { store, epochSig, userSig } = setup(getMyPayments);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('loading');

    // Account switches before prior response resolves
    epochSig.set(2);
    userSig.set({
      userId: 20,
      email: 'beta@brevik.test',
      firstName: 'Beta',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    // Old user's response arrives late -> must be ignored
    pendingPage$.next(makePage([makePayment({ customerId: 10 })]));
    expect(store.cards()).toEqual([]);
    expect(store.loadState()).toBe('idle');
  });

  it('surfaces 503 API errors cleanly', () => {
    const getMyPayments = vi.fn().mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'GATEWAY',
            status: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            message: 'Payment service temporarily unavailable',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/api/payments/my',
            isNetworkError: false,
          }),
      ),
    );
    const { store } = setup(getMyPayments);

    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(503);
    expect(store.errorMessage()).toContain('unavailable');
  });
});
