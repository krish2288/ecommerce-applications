import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError, ApiErrorKind } from '../../../core/errors/api-error.model';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDashboardStatsDto, OrderDto } from '../../orders/data/order.model';
import { AdminOrderStore } from './admin-order.store';
import { evaluateAdminOrderTransitions } from './admin-order.utils';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 21,
    orderNumber: 'ORD-20261214-0021',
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
    shippingAddress: '420 Mercer Street, NY',
    failureReason: null,
    createdAt: '2026-12-14T10:00:00Z',
    items: [
      {
        id: 1,
        productId: 5,
        productName: 'Studio Headphones',
        productSku: 'ELEC-001',
        quantity: 1,
        unitPrice: 100,
        subtotal: 100,
        reservationStatus: 'CONFIRMED',
      },
    ],
    ...overrides,
  };
}

const DEFAULT_STATS: OrderDashboardStatsDto = {
  totalOrders: 4,
  pendingOrders: 1,
  confirmedOrders: 1,
  processingOrders: 1,
  shippedOrders: 0,
  deliveredOrders: 1,
  cancelledOrders: 0,
  failedOrders: 0,
};

function makeApiError(
  status: number,
  kind: ApiErrorKind,
  message: string,
  isNetworkError = false,
): ApiError {
  return new ApiError({
    kind,
    status,
    errorCode: kind,
    message,
    fieldErrors: null,
    requestId: 'req-test',
    timestamp: null,
    path: '/api/orders',
    isNetworkError,
  });
}

describe('AdminOrderStore', () => {
  function setup() {
    const storeMap = new Map<string, string>();
    const userSignal = signal<AuthUser | null>({
      userId: 1,
      email: 'ops@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });
    const epochSignal = signal(1);

    const getAllOrders = vi.fn().mockReturnValue(
      of({
        content: [makeOrder()],
        number: 0,
        size: 20,
        totalElements: 1,
        totalPages: 1,
        first: true,
        last: true,
        empty: false,
      }),
    );
    const getOrdersByCustomerId = vi.fn().mockReturnValue(
      of({
        content: [makeOrder({ id: 22, orderNumber: 'ORD-22', customerId: 10 })],
        number: 0,
        size: 20,
        totalElements: 1,
        totalPages: 1,
        first: true,
        last: true,
        empty: false,
      }),
    );
    const getOrderById = vi.fn().mockReturnValue(of(makeOrder()));
    const getOrderByNumber = vi.fn().mockReturnValue(of(makeOrder()));
    const getDashboardStats = vi.fn().mockReturnValue(of(DEFAULT_STATS));
    const updateOrderStatus = vi
      .fn()
      .mockReturnValue(of(makeOrder({ orderStatus: 'PROCESSING' })));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminOrderStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => userSignal() !== null),
            isAdmin: computed(() => userSignal()?.role === 'ADMIN'),
            user: userSignal.asReadonly(),
            sessionEpoch: epochSignal.asReadonly(),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getAllOrders,
            getOrdersByCustomerId,
            getOrderById,
            getOrderByNumber,
            getDashboardStats,
            updateOrderStatus,
          },
        },
        {
          provide: SafeStorage,
          useValue: {
            getItem: (k: string) => storeMap.get(k) ?? null,
            setItem: (k: string, v: string) => {
              storeMap.set(k, v);
              return true;
            },
            removeItem: (k: string) => {
              storeMap.delete(k);
              return true;
            },
          },
        },
      ],
    });

    const store = TestBed.inject(AdminOrderStore);
    TestBed.flushEffects();
    return {
      store,
      userSignal,
      epochSignal,
      storeMap,
      getAllOrders,
      getOrdersByCustomerId,
      getOrderById,
      getOrderByNumber,
      getDashboardStats,
      updateOrderStatus,
    };
  }

  it('loads orders and independent stats while gracefully preserving list if stats fail', () => {
    const { store, getDashboardStats } = setup();
    getDashboardStats.mockReturnValueOnce(
      throwError(() => makeApiError(503, 'GATEWAY', 'Stats timeout')),
    );

    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 });

    expect(store.listStatus()).toBe('loaded');
    expect(store.orders().length).toBe(1);
    expect(store.statsStatus()).toBe('unavailable');
    expect(store.detailOrder()?.id).toBe(21);
  });

  it('detects out-of-range page and schedules recovery to last valid page', () => {
    const { store, getAllOrders } = setup();
    getAllOrders.mockReturnValueOnce(
      of({
        content: [],
        number: 5,
        size: 20,
        totalElements: 40,
        totalPages: 2,
        first: false,
        last: true,
        empty: true,
      }),
    );

    store.loadOrdersAndStats({ mode: 'all', q: '', page: 5, size: 20 });
    expect(store.outOfRangeRecoveryPage()).toBe(1);
  });

  it('clears all cached admin orders immediately on 403 or session epoch switch', () => {
    const { store, epochSignal, getAllOrders } = setup();
    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 });
    expect(store.orders().length).toBe(1);

    // Session epoch increment wipes cached order records & selection immediately
    epochSignal.set(2);
    TestBed.flushEffects();
    expect(store.orders().length).toBe(0);
    expect(store.detailOrder()).toBeNull();
    expect(store.stats()).toBeNull();

    // 403 response triggers full wipe
    getAllOrders.mockReturnValueOnce(
      throwError(() => makeApiError(403, 'FORBIDDEN', 'Forbidden')),
    );
    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 });
    expect(store.listStatus()).toBe('unauthorized');
    expect(store.orders().length).toBe(0);
    expect(store.stats()).toBeNull();
  });

  it('rejects stale in-flight responses when admin switches sessions', () => {
    const { store, userSignal, epochSignal, getAllOrders } = setup();
    const pending$ = new Subject<{
      content: OrderDto[];
      number: number;
      size: number;
      totalElements: number;
      totalPages: number;
      first: boolean;
      last: boolean;
      empty: boolean;
    }>();
    getAllOrders.mockReturnValueOnce(pending$.asObservable());

    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 });
    expect(store.listStatus()).toBe('loading');

    userSignal.set({
      userId: 2,
      email: 'admin2@brevik.test',
      firstName: 'Second',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    epochSignal.set(2);
    TestBed.flushEffects();

    pending$.next({
      content: [makeOrder({ id: 99, orderNumber: 'ORD-STALE' })],
      number: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      first: true,
      last: true,
      empty: false,
    });
    pending$.complete();

    expect(store.orders().length).toBe(0);
  });

  it('reconciles committed-response-loss status transitions via authoritative GET without duplicate PUT', () => {
    const { store, getOrderById, updateOrderStatus } = setup();
    const confirmed = makeOrder();
    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 });

    const action = evaluateAdminOrderTransitions(confirmed, false).nextStep!;
    updateOrderStatus.mockReturnValueOnce(
      throwError(() => makeApiError(504, 'GATEWAY', 'Gateway timeout', true)),
    );
    getOrderById.mockReturnValueOnce(of(makeOrder({ orderStatus: 'PROCESSING' })));

    store.executeLifecycleTransition(confirmed, action);

    expect(updateOrderStatus).toHaveBeenCalledTimes(1);
    expect(store.detailOrder()?.orderStatus).toBe('PROCESSING');
    expect(store.hasUnresolvedMutations()).toBe(false);
    expect(store.mutationNotice()?.kind).toBe('success');
  });

  it('locks duplicate mutations on definite 409 conflict and refreshes authoritative state', () => {
    const { store, getOrderById, updateOrderStatus } = setup();
    const confirmed = makeOrder();
    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 });

    const action = evaluateAdminOrderTransitions(confirmed, false).nextStep!;
    updateOrderStatus.mockReturnValueOnce(
      throwError(() =>
        makeApiError(409, 'API_FAILURE', 'Invalid order status transition from PROCESSING to PROCESSING'),
      ),
    );
    getOrderById.mockReturnValueOnce(of(makeOrder({ orderStatus: 'PROCESSING' })));

    store.executeLifecycleTransition(confirmed, action);

    expect(store.mutationNotice()?.kind).toBe('error');
    expect(store.detailOrder()?.orderStatus).toBe('PROCESSING');
    expect(store.hasUnresolvedMutations()).toBe(false);
  });

  it('preserves invalid-id detail state when loading orders with malformed deep-link param', () => {
    const { store, getOrderById } = setup();
    store.loadOrdersAndStats({ mode: 'all', q: '', page: 0, size: 20 }, 'abc');
    expect(store.detailStatus()).toBe('invalid-id');
    expect(store.detailOrder()).toBeNull();
    expect(getOrderById).not.toHaveBeenCalled();
  });
});
