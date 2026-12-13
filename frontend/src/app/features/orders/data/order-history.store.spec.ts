import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from './order-api.service';
import { OrderHistoryStore } from './order-history.store';
import { OrderDto } from './order.model';

function makeOrder(id: number, customerId = 10): OrderDto {
  return {
    id,
    orderNumber: `ORD-${id}`,
    customerId,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: 'Private address never rendered on list cards',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 5,
        productName: 'USB-C Hub',
        productSku: 'ELEC-003',
        quantity: 1,
        unitPrice: 100,
        subtotal: 100,
        reservationStatus: 'CONFIRMED',
      },
    ],
    createdAt: '2026-12-13T18:00:00',
  };
}

function makePage(
  content: readonly OrderDto[],
  page = 0,
  size = 10,
  totalElements = content.length,
  totalPages = content.length === 0 ? 0 : 1,
): PageResponse<OrderDto> {
  return {
    content,
    number: page,
    size,
    totalElements,
    totalPages,
    first: page === 0,
    last: page >= totalPages - 1,
    empty: content.length === 0,
  };
}

describe('OrderHistoryStore', () => {
  function setup() {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Alpha',
      lastName: 'User',
      role: 'CUSTOMER',
    });

    const getMyOrders = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        OrderHistoryStore,
        { provide: OrderApiService, useValue: { getMyOrders } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
      ],
    });

    return {
      store: TestBed.inject(OrderHistoryStore),
      getMyOrders,
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('loads paginated customer orders cleanly and handles empty history vs 503 error + retry', () => {
    const { store, getMyOrders } = setup();
    getMyOrders
      .mockReturnValueOnce(of(makePage([makeOrder(101)], 0, 5, 6, 2)))
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: null,
              message: 'Order service unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/orders/my',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(of(makePage([], 0, 5, 0, 0)));

    store.loadPage({ page: 0, size: 5 });
    expect(getMyOrders).toHaveBeenCalledWith(0, 5);
    expect(store.loadState()).toBe('loaded');
    expect(store.cards().length).toBe(1);
    expect(store.pageMeta().totalElements).toBe(6);

    // 503 failure must NEVER masquerade as empty history
    store.loadPage({ page: 1, size: 5 });
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(503);
    expect(store.cards().length).toBe(0);

    // Explicit read-only retry on empty account returns 'empty'
    store.loadPage({ page: 0, size: 5 });
    expect(store.loadState()).toBe('empty');
  });

  it('cancels stale page requests via switchMap, clears stale cards on page change, and handles account switch/logout', () => {
    const { store, getMyOrders, isAuthSig, epochSig, userSig } = setup();
    const first$ = new Subject<PageResponse<OrderDto>>();
    const second$ = new Subject<PageResponse<OrderDto>>();
    getMyOrders
      .mockReturnValueOnce(first$.asObservable())
      .mockReturnValueOnce(second$.asObservable());

    store.loadPage({ page: 0, size: 5 });
    expect(store.isLoading()).toBe(true);

    // Switch page before first$ settles
    store.loadPage({ page: 1, size: 5 });
    first$.next(makePage([makeOrder(999)], 0, 5, 1, 1));
    expect(store.cards().length).toBe(0);

    second$.next(makePage([makeOrder(102)], 1, 5, 6, 2));
    expect(store.loadState()).toBe('loaded');
    expect(store.cards()[0].order.id).toBe(102);

    // Changing customer session clears previous customer data immediately
    epochSig.set(2);
    userSig.set({
      userId: 20,
      email: 'beta@brevik.test',
      firstName: 'Beta',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();
    expect(store.cards().length).toBe(0);
    expect(store.loadState()).toBe('idle');

    // Logout clears state
    isAuthSig.set(false);
    epochSig.set(3);
    userSig.set(null);
    TestBed.flushEffects();
    expect(store.cards().length).toBe(0);
  });

  it('fails closed on cross-customer records, handles 403, and computes out-of-range recovery page', () => {
    const { store, getMyOrders } = setup();

    // Cross-customer mismatch rejected
    getMyOrders.mockReturnValueOnce(of(makePage([makeOrder(55, 999)], 0, 10)));
    store.loadPage({ page: 0, size: 10 });
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(store.cards().length).toBe(0);

    // Out-of-range page=4 when totalPages=2
    getMyOrders.mockReturnValueOnce(of(makePage([], 4, 10, 15, 2)));
    store.loadPage({ page: 4, size: 10 });
    expect(store.outOfRangeTargetPage()).toBe(1);
  });
});
