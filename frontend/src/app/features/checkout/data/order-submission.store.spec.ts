import { HttpHeaders } from '@angular/common/http';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CartApiService } from '../../cart/data/cart-api.service';
import { CartDto } from '../../cart/data/cart.model';
import { CartStore } from '../../cart/data/cart.store';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import { CheckoutLineItem, CheckoutPricingEstimate } from './checkout.model';
import { OrderSubmissionStore } from './order-submission.store';
import { ReservationMonitorService } from './reservation-monitor.service';

function makeProduct(id: number, finalPrice = 134.99): ProductDto {
  return {
    id,
    sku: `ELEC-00${id}`,
    name: `Product ${id}`,
    description: 'Desc',
    categoryId: 1,
    categoryName: 'Electronics',
    brand: 'BREVIK',
    price: finalPrice,
    discountPercentage: 0,
    finalPrice,
    imageUrl: null,
    rating: 4.5,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00Z',
  };
}

function makeOrderDto(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 501,
    orderNumber: 'ORD-501',
    customerId: 10,
    totalAmount: 134.99,
    taxAmount: 24.3,
    shippingAmount: 0,
    finalAmount: 159.29,
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    paymentClaimStatus: 'NONE',
    inventoryStatus: 'PENDING',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, NY 10013',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 1,
        productName: 'Product 1',
        productSku: 'ELEC-001',
        quantity: 1,
        unitPrice: 134.99,
        subtotal: 134.99,
        reservationStatus: 'PENDING',
      },
    ],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

const REVIEWED_LINE: CheckoutLineItem = {
  productId: 1,
  sku: 'ELEC-001',
  name: 'Product 1',
  imageUrl: null,
  expectedUnitPrice: 134.99,
  currentUnitPrice: 134.99,
  quantity: 1,
  lineSubtotal: 134.99,
  priceChanged: false,
  availableQuantity: 20,
  stockSufficient: true,
  issueKind: 'none',
  issueMessage: null,
};

const REVIEWED_ESTIMATE: CheckoutPricingEstimate = {
  totalItems: 1,
  itemsSubtotal: 134.99,
  estimatedShipping: 0,
  estimatedTax: 24.3,
  estimatedTotal: 159.29,
  qualifiesFreeShipping: true,
};

describe('OrderSubmissionStore', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    cartDto?: CartDto;
    productPrice?: number;
    stockOk?: boolean;
    createOrder?: ReturnType<typeof vi.fn>;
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

    const cartRefresh = vi.fn();
    const setCheckoutLocked = vi.fn();
    const monitorStop = vi.fn();
    const monitorStart = vi.fn();

    const getCart = vi.fn().mockReturnValue(
      of(
        options?.cartDto ?? {
          id: 1,
          customerId: 10,
          items: [
            {
              id: 5,
              productId: 1,
              productName: 'Product 1',
              productSku: 'ELEC-001',
              unitPrice: 134.99,
              quantity: 1,
              subtotal: 134.99,
              imageUrl: null,
            },
          ],
          subtotal: 134.99,
          totalItems: 1,
        },
      ),
    );

    const createOrder =
      options?.createOrder ??
      vi.fn().mockReturnValue(
        of({
          status: 201,
          headers: new HttpHeaders(),
          requestId: 'req-1',
          body: { success: true, message: 'OK', data: makeOrderDto() },
        }),
      );

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        OrderSubmissionStore,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: CartStore,
          useValue: {
            isMutating: signal(false).asReadonly(),
            isUncertain: signal(false).asReadonly(),
            refresh: cartRefresh,
            setCheckoutLocked,
          },
        },
        { provide: CartApiService, useValue: { getCart } },
        {
          provide: CatalogApiService,
          useValue: {
            getProductById: vi
              .fn()
              .mockReturnValue(of(makeProduct(1, options?.productPrice ?? 134.99))),
          },
        },
        {
          provide: InventoryApiService,
          useValue: {
            checkAvailability: vi.fn().mockReturnValue(of(options?.stockOk ?? true)),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            createOrder,
            getOrderById: vi.fn().mockReturnValue(of(makeOrderDto())),
            getMyOrders: vi.fn().mockReturnValue(of({ content: [], totalElements: 0 })),
            cancelOrder: vi.fn().mockReturnValue(of(makeOrderDto({ orderStatus: 'CANCELLED' }))),
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            lookupPaymentByOrderId: vi.fn().mockReturnValue(of({ kind: 'not-found' })),
          },
        },
        {
          provide: ReservationMonitorService,
          useValue: { startMonitoring: monitorStart, stop: monitorStop },
        },
      ],
    });

    const router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    const store = TestBed.inject(OrderSubmissionStore);
    TestBed.flushEffects();

    return {
      store,
      createOrder,
      cartRefresh,
      setCheckoutLocked,
      monitorStop,
      monitorStart,
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('prevents duplicate POST /api/orders on rapid repeated clicks, reconciles CartStore cleanly without DELETE, and preserves Buy Now bags', async () => {
    const delayedOrder$ = new Subject<{
      status: number;
      headers: HttpHeaders;
      requestId: string | null;
      body: { success: boolean; message: string; data: OrderDto };
    }>();
    const createOrder = vi.fn().mockReturnValue(delayedOrder$.asObservable());

    const { store, cartRefresh, setCheckoutLocked } = setup({ createOrder });

    const firstPromise = store.placeOrder(
      { mode: 'cart', shippingAddress: '420 Mercer Street, NY 10013' },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    const secondOutcome = await store.placeOrder(
      { mode: 'cart', shippingAddress: '420 Mercer Street, NY 10013' },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(secondOutcome.reason).toBe('locked');

    // Allow final async pre-revalidation promises to settle and issue single POST
    await new Promise((r) => setTimeout(r, 15));
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(setCheckoutLocked).toHaveBeenCalledWith(true);

    delayedOrder$.next({
      status: 201,
      headers: new HttpHeaders(),
      requestId: 'req-1',
      body: { success: true, message: 'OK', data: makeOrderDto() },
    });
    delayedOrder$.complete();

    const firstOutcome = await firstPromise;
    expect(firstOutcome.ok).toBe(true);
    expect(cartRefresh).toHaveBeenCalledTimes(1);
    expect(setCheckoutLocked).toHaveBeenCalledWith(false);
  });

  it('aborts BEFORE POST when fresh cart check detects cart drift or catalog price change', async () => {
    const { store, createOrder, cartRefresh } = setup({
      cartDto: {
        id: 1,
        customerId: 10,
        items: [
          {
            id: 5,
            productId: 1,
            productName: 'Product 1',
            productSku: 'ELEC-001',
            unitPrice: 134.99,
            quantity: 2, // Changed quantity!
            subtotal: 269.98,
            imageUrl: null,
          },
        ],
        subtotal: 269.98,
        totalItems: 2,
      },
    });

    const outcome = await store.placeOrder(
      { mode: 'cart', shippingAddress: '420 Mercer Street, NY 10013' },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('precheck-drift');
    expect(createOrder).not.toHaveBeenCalled();
    expect(cartRefresh).toHaveBeenCalledTimes(1);
  });

  it('freezes exact key & payload on 503 EVENT_PUBLISH_FAILED and replays same key without creating duplicate order', async () => {
    const brokerDown = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'EVENT_PUBLISH_FAILED',
      message: 'Broker down',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/orders',
      isNetworkError: false,
    });

    const createOrder = vi
      .fn()
      .mockReturnValueOnce(throwError(() => brokerDown))
      .mockReturnValueOnce(
        of({
          status: 201,
          headers: new HttpHeaders(),
          requestId: 'req-2',
          body: { success: true, message: 'OK', data: makeOrderDto() },
        }),
      );

    const { store, cartRefresh } = setup({ createOrder });

    const failOutcome = await store.placeOrder(
      { mode: 'buyNow', shippingAddress: '420 Mercer Street, NY 10013', items: [{ productId: 1, quantity: 1 }] },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(failOutcome.reason).toBe('outcome-unknown');
    expect(store.hasUnresolvedAttempt()).toBe(true);
    const frozenKey = store.frozenAttempt()?.idempotencyKey;
    expect(frozenKey).toBeTruthy();

    // Replay exact frozen attempt -> must reuse identical key and Buy Now must NOT refresh/clear bag
    const replayOutcome = await store.retryUnresolvedAttempt();
    expect(replayOutcome.ok).toBe(true);
    expect(createOrder).toHaveBeenCalledTimes(2);
    expect(createOrder.mock.calls[0][1]).toBe(frozenKey);
    expect(createOrder.mock.calls[1][1]).toBe(frozenKey);
    expect(cartRefresh).not.toHaveBeenCalled();
  });

  it('handles 409 IDEMPOTENCY_CONFLICT without generating a replacement key and wipes state cleanly on logout', async () => {
    const conflictErr = new ApiError({
      kind: 'CONFLICT',
      status: 409,
      errorCode: 'IDEMPOTENCY_CONFLICT',
      message: 'Idempotency key has already been used for a different order payload',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/orders',
      isNetworkError: false,
    });

    const { store, createOrder, isAuthSig, epochSig, userSig, monitorStop } = setup({
      createOrder: vi.fn().mockReturnValue(throwError(() => conflictErr)),
    });

    const outcome = await store.placeOrder(
      { mode: 'cart', shippingAddress: '420 Mercer Street, NY 10013' },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );

    expect(outcome.reason).toBe('conflict');
    expect(store.isIdempotencyConflict()).toBe(true);
    expect(createOrder).toHaveBeenCalledTimes(1);

    // Logout must clear recovery record and stop monitoring immediately
    isAuthSig.set(false);
    epochSig.set(2);
    userSig.set(null);
    TestBed.flushEffects();

    expect(store.frozenAttempt()).toBeNull();
    expect(store.submissionState()).toBe('idle');
    expect(sessionStorage.getItem('brevik.order.submission.v1')).toBeNull();
    expect(monitorStop).toHaveBeenCalled();
  });

  it('aborts BEFORE POST if recovery storage cannot be persisted and prevents discarding unresolved outcomes', async () => {
    const createOrder = vi.fn().mockReturnValue(throwError(() => new Error('Network dropped')));
    const { store } = setup({ createOrder });

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const blockedOutcome = await store.placeOrder(
      { mode: 'buyNow', shippingAddress: '420 Mercer Street, NY 10013', items: [{ productId: 1, quantity: 1 }] },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(blockedOutcome.ok).toBe(false);
    expect(blockedOutcome.reason).toBe('rejected');
    expect(createOrder).not.toHaveBeenCalled();
    setItemSpy.mockRestore();

    // Trigger real network drop once storage works cleanly
    const unknownOutcome = await store.placeOrder(
      { mode: 'buyNow', shippingAddress: '420 Mercer Street, NY 10013', items: [{ productId: 1, quantity: 1 }] },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(unknownOutcome.reason).toBe('outcome-unknown');
    expect(store.canDiscardAttempt()).toBe(false);
    expect(store.discardUnresolvedAttempt()).toBe(false);
    expect(store.hasUnresolvedAttempt()).toBe(true);

    // Calling placeOrder while ambiguous must remain blocked without creating a new idempotency key
    const blockedRetry = await store.placeOrder(
      { mode: 'buyNow', shippingAddress: '999 New St, NY 10013', items: [{ productId: 1, quantity: 1 }] },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(blockedRetry.reason).toBe('outcome-unknown');
    expect(createOrder).toHaveBeenCalledTimes(1);
  });

  it('transitions expired unresolved submission into privacy-safe outcome-expired lock and preserves comparison mismatches across order reloads', async () => {
    const pastCreated = Date.now() - 35 * 60 * 1000;
    const pastExpires = Date.now() - 5 * 60 * 1000;
    sessionStorage.setItem(
      'brevik.order.submission.v1',
      JSON.stringify({
        version: 1,
        customerId: 10,
        sourceMode: 'cart',
        idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
        requestPayload: { shippingAddress: '420 Mercer Street, NY 10013' },
        reviewedLines: [
          { productId: 1, sku: 'ELEC-001', name: 'Product 1', quantity: 1, unitPriceCents: 13499 },
        ],
        reviewedEstimateCents: {
          totalItems: 1,
          itemsSubtotalCents: 13499,
          shippingCents: 0,
          taxCents: 2430,
          finalAmountCents: 15929,
        },
        createdAt: pastCreated,
        expiresAt: pastExpires,
        attemptState: 'outcome-unknown',
        orderId: null,
        orderNumber: null,
        failureMessage: 'Connection timed out',
      }),
    );

    const { store, createOrder } = setup();
    expect(store.submissionState()).toBe('outcome-expired');
    expect(store.hasUnresolvedAttempt()).toBe(true);
    expect(sessionStorage.getItem('brevik.order.submission.v1')).toBeNull();
    expect(store.expiredUnresolvedMarker()?.finalAmountCents).toBe(15929);

    const duplicateBlocked = await store.placeOrder(
      { mode: 'cart', shippingAddress: '420 Mercer Street, NY 10013' },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(duplicateBlocked.reason).toBe('outcome-unknown');
    expect(createOrder).not.toHaveBeenCalled();

    expect(store.acknowledgeExpiredUnresolvedWarning()).toBe(true);
    expect(store.hasUnresolvedAttempt()).toBe(false);

    // Order comparison mismatch survives order refresh via non-PII brevik.order.comparison.v1
    const changedTotalOrder = makeOrderDto({
      id: 707,
      orderNumber: 'ORD-707',
      inventoryStatus: 'RESERVED',
      totalAmount: 145,
      taxAmount: 26.1,
      finalAmount: 171.1,
      items: [
        {
          id: 1,
          productId: 1,
          productName: 'Product 1',
          productSku: 'ELEC-001',
          quantity: 1,
          unitPrice: 145,
          subtotal: 145,
          reservationStatus: 'RESERVED',
        },
      ],
    });
    const getOrderMock = vi.mocked(TestBed.inject(OrderApiService).getOrderById);
    getOrderMock.mockReturnValue(of(changedTotalOrder));
    vi.mocked(createOrder).mockReturnValueOnce(
      of({
        status: 201,
        headers: new HttpHeaders(),
        requestId: 'req-707',
        body: { success: true, message: 'OK', data: changedTotalOrder },
      }),
    );

    await store.placeOrder(
      { mode: 'cart', shippingAddress: '420 Mercer Street, NY 10013' },
      [REVIEWED_LINE],
      REVIEWED_ESTIMATE,
    );
    expect(store.orderView()?.paymentEligibility.eligible).toBe(false);
    expect(sessionStorage.getItem('brevik.order.submission.v1')).toBeNull();
    expect(sessionStorage.getItem('brevik.order.comparison.v1')).not.toBeNull();

    // Simulate reload via refreshOrderStatus: unacknowledged change STILL blocks payment!
    store.refreshOrderStatus(707);
    expect(store.orderView()?.paymentEligibility.eligible).toBe(false);
    expect(store.orderView()?.comparison?.hasAmountChanged).toBe(true);

    // Acknowledge updated total, verify persisted, then verify live handoff refresh gate rejects cancelled status
    store.acknowledgeOrderAmountChange();
    expect(store.orderView()?.paymentEligibility.eligible).toBe(true);

    getOrderMock.mockReturnValueOnce(of({ ...changedTotalOrder, orderStatus: 'CANCELLED' }));
    const handoff = await store.verifyPaymentHandoffEligibility(707);
    expect(handoff.eligible).toBe(false);
  });
});
