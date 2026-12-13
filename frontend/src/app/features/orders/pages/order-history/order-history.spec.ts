import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../../core/api/page-response.model';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { OrderApiService } from '../../data/order-api.service';
import { OrderDto } from '../../data/order.model';
import { OrderHistoryPage } from './order-history';

function buildOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 18,
    orderNumber: 'ORD-2FE39C01',
    customerId: 10,
    totalAmount: 134.97,
    taxAmount: 24.29,
    shippingAmount: 0,
    finalAmount: 159.26,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '101 SECRET STREET MUST NOT APPEAR',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 3,
        productName: 'Ultra Wide Reference Monitor With Extended Description For Wrapping',
        productSku: 'ELEC-003',
        quantity: 2,
        unitPrice: 47.49,
        subtotal: 94.98,
        reservationStatus: 'CONFIRMED',
      },
      {
        id: 2,
        productId: 4,
        productName: 'Portable Power Bank 20000mAh',
        productSku: 'ELEC-004',
        quantity: 1,
        unitPrice: 39.99,
        subtotal: 39.99,
        reservationStatus: 'CONFIRMED',
      },
      {
        id: 3,
        productId: 5,
        productName: 'Studio Dock',
        productSku: 'ELEC-005',
        quantity: 1,
        unitPrice: 120.0,
        subtotal: 120.0,
        reservationStatus: 'CONFIRMED',
      },
    ],
    createdAt: '2026-12-13T18:11:21',
    ...overrides,
  };
}

describe('OrderHistoryPage', () => {
  function setup(queryInit: Record<string, string> = {}) {
    const queryParamMap$ = new BehaviorSubject(convertToParamMap(queryInit));
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Alpha',
      lastName: 'Customer',
      role: 'CUSTOMER',
    });
    const getMyOrders = vi.fn();

    TestBed.configureTestingModule({
      imports: [OrderHistoryPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { queryParamMap: queryParamMap$.asObservable() },
        },
        { provide: OrderApiService, useValue: { getMyOrders } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: userSig.asReadonly(),
          },
        },
      ],
    });

    return {
      queryParamMap$,
      getMyOrders,
      router: TestBed.inject(Router),
    };
  }

  it('renders order cards with line/unit counts, +more indicator, privacy boundaries, and read-only navigation actions', async () => {
    const { getMyOrders } = setup();
    const page: PageResponse<OrderDto> = {
      content: [
        buildOrder(),
        buildOrder({
          id: 19,
          orderNumber: 'ORD-UNKNOWN9',
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
          paymentClaimStatus: 'UNKNOWN',
          inventoryStatus: 'RESERVED',
          finalAmount: 57.18,
          items: [],
        }),
        buildOrder({
          id: 20,
          orderNumber: 'ORD-UNPAID1',
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
          paymentClaimStatus: 'NONE',
          inventoryStatus: 'RESERVED',
          reconciliationStatus: 'NONE',
          finalAmount: 42.0,
          items: [],
        }),
        buildOrder({
          id: 21,
          orderNumber: 'ORD-RESV21',
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
          paymentClaimStatus: 'NONE',
          inventoryStatus: 'PENDING',
          reconciliationStatus: 'NONE',
          finalAmount: 42.0,
          items: [],
        }),
      ],
      totalElements: 4,
      totalPages: 1,
      size: 10,
      number: 0,
      first: true,
      last: true,
      empty: false,
    };
    getMyOrders.mockReturnValue(of(page));

    const fixture = TestBed.createComponent(OrderHistoryPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('My Orders');
    expect(el.textContent).toContain('4 orders (newest first)');
    expect(el.textContent).toContain('ORD-2FE39C01');
    expect(el.textContent).toContain('3 lines');
    expect(el.textContent).toContain('4 units');
    expect(el.textContent).toContain('+1 more item');
    expect(el.textContent).toContain('Payment outcome unconfirmed');
    expect(el.textContent).not.toContain('101 SECRET STREET MUST NOT APPEAR');
    expect(el.textContent).not.toMatch(/Cancel Order|Pay Now|Process Refund/i);

    const links = Array.from(el.querySelectorAll('.oh-card__cta')).map((a) =>
      a.getAttribute('href'),
    );
    expect(links).toEqual([
      '/account/orders/18',
      '/orders/18/confirmation',
      '/account/orders/19',
      '/checkout/payment/19',
      '/account/orders/20',
      '/checkout/order/20',
      '/account/orders/21',
    ]);
    const linkLabels = Array.from(el.querySelectorAll('.oh-card__cta')).map((a) =>
      a.textContent?.trim(),
    );
    expect(linkLabels).toEqual([
      'View Order Details',
      'View Confirmation & Receipt',
      'View Order Details',
      'Check Payment Status',
      'View Order Details',
      'Review & Pay Order',
      'View Order Details',
    ]);
  });

  it('shows Continue Shopping empty state when totalElements is 0, and distinct ErrorState on 503', async () => {
    const { getMyOrders, router } = setup();
    const navUrlSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    getMyOrders
      .mockReturnValueOnce(
        of({
          content: [],
          totalElements: 0,
          totalPages: 0,
          size: 10,
          number: 0,
          first: true,
          last: true,
          empty: true,
        }),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: null,
              message: 'Gateway timeout',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/orders/my',
              isNetworkError: false,
            }),
        ),
      );

    const fixture = TestBed.createComponent(OrderHistoryPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('No orders placed yet');
    const shopBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Continue Shopping'),
    ) as HTMLButtonElement;
    shopBtn.click();
    expect(navUrlSpy).toHaveBeenCalledWith('/catalog');

    // Refresh now hits 503
    const refreshBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Refresh Orders'),
    ) as HTMLButtonElement;
    refreshBtn.click();
    await fixture.whenStable();
    expect(el.textContent).toContain('Unable to load orders');
    expect(el.textContent).toContain('Gateway timeout');
    expect(el.textContent).not.toContain('No orders placed yet');
  });
});
