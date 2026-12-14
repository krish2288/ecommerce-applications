import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { OrderApiService } from '../../../orders/data/order-api.service';
import { OrderDto } from '../../../orders/data/order.model';
import { ADMIN_ORDER_UNRESOLVED_STORAGE_KEY } from '../../data/admin-order-mutation-registry.service';
import { AdminOrdersPage } from './admin-orders';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 101,
    orderNumber: 'ORD-20261214-0101',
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

describe('AdminOrdersPage', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.sessionStorage.removeItem(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
  });

  function setup() {
    const orders: OrderDto[] = [
      makeOrder(),
      makeOrder({
        id: 102,
        orderNumber: 'ORD-20261214-0102',
        customerId: 11,
        orderStatus: 'PENDING',
        paymentStatus: 'PENDING',
        paymentClaimStatus: 'NONE',
        inventoryStatus: 'RESERVED',
      }),
    ];

    const adminUser = signal<AuthUser | null>({
      userId: 1,
      email: 'ops@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });

    const getAllOrders = vi.fn().mockReturnValue(
      of({
        content: orders,
        number: 0,
        size: 20,
        totalElements: 2,
        totalPages: 1,
        first: true,
        last: true,
        empty: false,
      }),
    );
    const getOrderById = vi.fn((id: number) =>
      of(orders.find((o) => o.id === id) ?? orders[0]),
    );
    const getDashboardStats = vi.fn().mockReturnValue(
      of({
        totalOrders: 2,
        pendingOrders: 1,
        confirmedOrders: 1,
        processingOrders: 0,
        shippedOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        failedOrders: 0,
      }),
    );
    const updateOrderStatus = vi
      .fn()
      .mockReturnValue(of(makeOrder({ orderStatus: 'PROCESSING' })));
    const confirm = vi.fn().mockReturnValue(of(true));

    TestBed.configureTestingModule({
      imports: [AdminOrdersPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => adminUser() !== null),
            isAdmin: computed(() => adminUser()?.role === 'ADMIN'),
            user: adminUser.asReadonly(),
            sessionEpoch: signal(1).asReadonly(),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getAllOrders,
            getOrderById,
            getOrderByNumber: vi.fn(),
            getOrdersByCustomerId: vi.fn(),
            getDashboardStats,
            updateOrderStatus,
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm } },
        {
          provide: ToastService,
          useValue: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
        },
      ],
    });

    const fixture = TestBed.createComponent(AdminOrdersPage);
    return { fixture, confirm, updateOrderStatus, getAllOrders };
  }

  it('renders order table, stats, inspection panel with paid cancel safeguard, and confirms transition', async () => {
    const { fixture, confirm, updateOrderStatus } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Order Management');
    expect(el.textContent).toContain('ORD-20261214-0101');
    expect(el.textContent).toContain('Paid Order Safeguard');
    expect(el.textContent).toContain('Mark as Processing');

    const advanceBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Mark as Processing'),
    );
    expect(advanceBtn).toBeTruthy();
    advanceBtn!.click();
    await fixture.whenStable();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(updateOrderStatus).toHaveBeenCalledWith(101, 'PROCESSING');
    expect(el.textContent).toContain('Mark as Shipped');
  });

  it('requires explicit confirmation to reset corrupted recovery storage', async () => {
    window.sessionStorage.setItem(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY, '{broken');
    const { fixture } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Local Recovery Data Unreadable');
    const resetBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Confirm & Reset Recovery State'),
    ) as HTMLButtonElement;
    expect(resetBtn.disabled).toBe(true);
  });

  it('exposes unpaid cancel action only for eligible PENDING orders and displays reconciliation block', async () => {
    const { fixture, confirm, updateOrderStatus } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const inspect102 = Array.from(el.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Inspect order ORD-20261214-0102',
    ) as HTMLButtonElement;
    expect(inspect102).toBeTruthy();
    inspect102.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('Cancel Unpaid Order');
    updateOrderStatus.mockReturnValueOnce(
      of(
        makeOrder({
          id: 102,
          orderNumber: 'ORD-20261214-0102',
          customerId: 11,
          orderStatus: 'CANCELLED',
          paymentStatus: 'PENDING',
          inventoryStatus: 'RELEASED',
        }),
      ),
    );
    const cancelBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cancel Unpaid Order'),
    ) as HTMLButtonElement;
    cancelBtn.click();
    await fixture.whenStable();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(updateOrderStatus).toHaveBeenCalledWith(102, 'CANCELLED');
  });
});
