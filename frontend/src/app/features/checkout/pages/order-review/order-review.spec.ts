import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { CartStore } from '../../../cart/data/cart.store';
import { OrderApiService } from '../../../orders/data/order-api.service';
import { OrderDto } from '../../../orders/data/order.model';
import { PaymentApiService } from '../../../payments/data/payment-api.service';
import { OrderSubmissionStore } from '../../data/order-submission.store';
import { OrderReviewPage } from './order-review';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 77,
    orderNumber: 'ORD-077',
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
        productName: 'Wireless Bluetooth Headphones',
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

describe('OrderReviewPage', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(order: OrderDto) {
    const param$ = new BehaviorSubject<ParamMap>(convertToParamMap({ orderId: String(order.id) }));
    const confirmSpy = vi.fn().mockReturnValue(of(true));
    const cancelOrder = vi.fn().mockReturnValue(
      of({ ...order, orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' }),
    );
    const getOrderById = vi.fn().mockReturnValue(of(order));

    TestBed.configureTestingModule({
      imports: [OrderReviewPage],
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
          provide: CartStore,
          useValue: {
            isMutating: signal(false).asReadonly(),
            isUncertain: signal(false).asReadonly(),
            refresh: vi.fn(),
            setCheckoutLocked: vi.fn(),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getOrderById,
            cancelOrder,
            getMyOrders: vi.fn().mockReturnValue(of({ content: [], totalElements: 0 })),
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            lookupPaymentByOrderId: vi.fn().mockReturnValue(of({ kind: 'not-found' })),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy } },
        { provide: ToastService, useValue: { info: vi.fn(), error: vi.fn() } },
      ],
    });

    const fixture = TestBed.createComponent(OrderReviewPage);
    return { fixture, confirmSpy, cancelOrder, submissionStore: TestBed.inject(OrderSubmissionStore) };
  }

  it('keeps Continue to Payment and Cancel Unpaid Order disabled while inventory is PENDING, enables when RESERVED, and confirms unpaid cancel', async () => {
    const pendingSetup = setup(makeOrder({ inventoryStatus: 'PENDING' }));
    await pendingSetup.fixture.whenStable();

    const pendingEl = pendingSetup.fixture.nativeElement as HTMLElement;
    expect(pendingEl.textContent).toContain('ORD-077');
    expect(pendingEl.textContent).toContain('Confirming Inventory Reservation');
    const pendingPayBtn = Array.from(
      pendingEl.querySelectorAll('app-authoritative-order-summary button'),
    ).find((b) => b.textContent?.includes('Continue to Payment')) as HTMLButtonElement;
    expect(pendingPayBtn?.disabled).toBe(true);
    const pendingCancelBtn = Array.from(pendingEl.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cancel Unpaid Order'),
    );
    expect(pendingCancelBtn).toBeFalsy();

    TestBed.resetTestingModule();
    const { fixture, confirmSpy, cancelOrder } = setup(makeOrder({ inventoryStatus: 'RESERVED' }));
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const cancelBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cancel Unpaid Order'),
    ) as HTMLButtonElement;
    expect(cancelBtn).toBeTruthy();
    cancelBtn.click();
    await fixture.whenStable();

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(cancelOrder).toHaveBeenCalledWith(77);
    expect(el.textContent).toContain('Order Cancelled');
  });

  it('enables Continue to Payment only when RESERVED and blocks on unacknowledged total change', async () => {
    sessionStorage.setItem(
      'brevik.order.submission.v1',
      JSON.stringify({
        version: 1,
        customerId: 10,
        sourceMode: 'cart',
        idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
        requestPayload: { shippingAddress: '420 Mercer Street, NY 10013' },
        reviewedLines: [
          {
            productId: 1,
            sku: 'ELEC-001',
            name: 'Wireless Bluetooth Headphones',
            quantity: 1,
            unitPriceCents: 12000,
          },
        ],
        reviewedEstimateCents: {
          totalItems: 1,
          itemsSubtotalCents: 12000,
          shippingCents: 0,
          taxCents: 2160,
          finalAmountCents: 14160,
        },
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        attemptState: 'order-created',
        orderId: 88,
        orderNumber: 'ORD-088',
        failureMessage: null,
      }),
    );

    const { fixture } = setup(
      makeOrder({
        id: 88,
        orderNumber: 'ORD-088',
        inventoryStatus: 'RESERVED',
      }),
    );
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Final Authoritative Order Total Updated');

    const payBtn = Array.from(el.querySelectorAll('app-authoritative-order-summary button')).find(
      (b) => b.textContent?.includes('Continue to Payment'),
    ) as HTMLButtonElement;
    expect(payBtn?.disabled).toBe(true);

    const confirmTotalBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Confirm Updated Total'),
    ) as HTMLButtonElement;
    confirmTotalBtn.click();
    await fixture.whenStable();

    expect(payBtn?.disabled).toBe(false);
  });

  it('requires explicit baseline confirmation when comparison evidence is missing and verifies live status before payment handoff', async () => {
    const { fixture, submissionStore } = setup(
      makeOrder({
        id: 99,
        orderNumber: 'ORD-099',
        inventoryStatus: 'RESERVED',
      }),
    );
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Checkout Comparison Snapshot Unavailable');

    const payBtn = Array.from(el.querySelectorAll('app-authoritative-order-summary button')).find(
      (b) => b.textContent?.includes('Continue to Payment'),
    ) as HTMLButtonElement;
    expect(payBtn?.disabled).toBe(true);

    const confirmBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Confirm Order Details'),
    ) as HTMLButtonElement;
    confirmBtn.click();
    await fixture.whenStable();

    expect(payBtn?.disabled).toBe(false);

    // Live handoff verification rejects navigation if server status changed to CANCELLED
    vi.mocked(TestBed.inject(OrderApiService).getOrderById).mockReturnValueOnce(
      of(makeOrder({ id: 99, orderNumber: 'ORD-099', orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' })),
    );
    const handoff = await submissionStore.verifyPaymentHandoffEligibility(99);
    expect(handoff.eligible).toBe(false);
  });
});
