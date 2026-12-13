import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter, Router } from '@angular/router';
import { throwError, BehaviorSubject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { ReservationMonitorService } from '../../../checkout/data/reservation-monitor.service';
import { PaymentApiService } from '../../../payments/data/payment-api.service';
import { PaymentLookupOutcome } from '../../../payments/data/payment.model';
import { OrderApiService } from '../../data/order-api.service';
import { OrderDto } from '../../data/order.model';
import { OrderDetailPage } from './order-detail';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 55,
    orderNumber: 'ORD-DETAIL55',
    customerId: 10,
    totalAmount: 199.99,
    taxAmount: 36,
    shippingAmount: 0,
    finalAmount: 235.99,
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    paymentClaimStatus: 'NONE',
    inventoryStatus: 'RESERVED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, Apt 4B, New York, NY 10013',
    failureReason: null,
    items: [
      {
        id: 1,
        productId: 2,
        productName: 'Smart Watch Pro',
        productSku: 'ELEC-002',
        quantity: 1,
        unitPrice: 199.99,
        subtotal: 199.99,
        reservationStatus: 'RESERVED',
      },
    ],
    createdAt: '2026-12-13T15:00:00',
    ...overrides,
  };
}

describe('OrderDetailPage', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    initialId?: string;
    order?: OrderDto;
    paymentLookup?: PaymentLookupOutcome;
    confirmResult?: boolean;
  }) {
    const param$ = new BehaviorSubject<ParamMap>(
      convertToParamMap({ id: options?.initialId ?? '55' }),
    );
    const getOrderById = vi
      .fn()
      .mockReturnValue(of(options?.order ?? makeOrder()));
    const cancelOrder = vi
      .fn()
      .mockReturnValue(
        of(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' })),
      );
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValue(of(options?.paymentLookup ?? ({ kind: 'not-found' } as PaymentLookupOutcome)));
    const confirmSpy = vi.fn().mockReturnValue(of(options?.confirmResult ?? true));

    TestBed.configureTestingModule({
      imports: [OrderDetailPage],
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
              email: 'alpha@brevik.test',
              firstName: 'Alpha',
              lastName: 'User',
              role: 'CUSTOMER',
            }).asReadonly(),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            getOrderById,
            getOrderItems: vi.fn().mockReturnValue(of([])),
            cancelOrder,
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            lookupPaymentByOrderId,
          },
        },
        {
          provide: ReservationMonitorService,
          useValue: {
            startMonitoring: vi.fn(),
            stop: vi.fn(),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy } },
        {
          provide: ToastService,
          useValue: {
            info: vi.fn(),
            warning: vi.fn(),
            error: vi.fn(),
            dismissByDedupeKey: vi.fn(),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(OrderDetailPage);
    return {
      fixture,
      param$,
      getOrderById,
      cancelOrder,
      confirmSpy,
      router: TestBed.inject(Router),
      toast: TestBed.inject(ToastService) as unknown as {
        info: ReturnType<typeof vi.fn>;
        warning: ReturnType<typeof vi.fn>;
        error: ReturnType<typeof vi.fn>;
        dismissByDedupeKey: ReturnType<typeof vi.fn>;
      },
    };
  }

  it('renders order snapshot, lifecycle timeline, shipping address, payment continuation, and executes confirmed unpaid cancellation', async () => {
    const { fixture, confirmSpy, cancelOrder } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('ORD-DETAIL55');
    expect(el.textContent).toContain('Smart Watch Pro');
    expect(el.textContent).toContain('$199.99');
    expect(el.textContent).toContain('420 Mercer Street, Apt 4B, New York, NY 10013');
    expect(el.querySelector('a[href="/checkout/order/55"]')?.textContent).toContain(
      'Review & Pay Order',
    );
    expect(el.querySelector('a[href="/checkout/review"]')).toBeNull();
    expect(el.textContent).toContain('Recorded Tax');
    expect(el.textContent).not.toContain('Estimated / Recorded Tax');

    const cancelBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cancel Unpaid Order'),
    ) as HTMLButtonElement;
    expect(cancelBtn).toBeTruthy();

    cancelBtn.click();
    await fixture.whenStable();

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(cancelOrder).toHaveBeenCalledWith(55);
  });

  it('causes zero cancellation writes when dialog is dismissed and hides cancellation for paid confirmed orders while exposing receipt link', async () => {
    const dismissSetup = setup({ confirmResult: false });
    await dismissSetup.fixture.whenStable();

    const el = dismissSetup.fixture.nativeElement as HTMLElement;
    const cancelBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cancel Unpaid Order'),
    ) as HTMLButtonElement;
    cancelBtn.click();
    await dismissSetup.fixture.whenStable();

    expect(dismissSetup.confirmSpy).toHaveBeenCalledTimes(1);
    expect(dismissSetup.cancelOrder).not.toHaveBeenCalled();

    // Paid confirmed order -> cancellation disabled, receipt link available
    TestBed.resetTestingModule();
    const paidSetup = setup({
      order: makeOrder({
        orderStatus: 'CONFIRMED',
        paymentStatus: 'COMPLETED',
        paymentClaimStatus: 'COMPLETED',
        inventoryStatus: 'CONFIRMED',
      }),
      paymentLookup: {
        kind: 'found',
        payment: {
          id: 91,
          paymentReference: 'PAY-91',
          orderId: 55,
          customerId: 10,
          amount: 235.99,
          currency: 'USD',
          refundedAmount: 0,
          refundableBalance: 235.99,
          paymentMethod: 'CARD',
          status: 'COMPLETED',
          gatewayTransactionId: 'GW-91',
          simulated: true,
          provider: 'SIMULATED',
          eventDispatchStatus: 'SENT',
          eventError: null,
          transactionDate: '2026-12-13T15:02:00',
          failureReason: null,
          createdAt: '2026-12-13T15:01:00',
          transactions: [],
          refunds: [],
        },
      },
    });
    await paidSetup.fixture.whenStable();

    const paidEl = paidSetup.fixture.nativeElement as HTMLElement;
    expect(paidEl.textContent).not.toContain('Cancel Unpaid Order');
    expect(paidEl.textContent).toContain('Paid orders cannot be cancelled directly');
    expect(paidEl.textContent).not.toContain('Settled Simulated Amount');
    expect(paidEl.textContent).toContain('Settled Amount');
    expect(paidEl.querySelector('a[href="/orders/55/confirmation"]')?.textContent).toContain(
      'View Confirmation & Receipt',
    );
  });

  it('dismisses stale Cancellation unconfirmed toast when authoritative refresh confirms CANCELLED', async () => {
    const cancel503 = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'GATEWAY',
            status: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            message: 'Broker unavailable',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: null,
            isNetworkError: false,
          }),
      ),
    );
    const s = setup();
    const orderApi = TestBed.inject(OrderApiService) as unknown as {
      getOrderById: ReturnType<typeof vi.fn>;
      cancelOrder: ReturnType<typeof vi.fn>;
    };
    orderApi.cancelOrder.mockImplementation(cancel503);

    await s.fixture.whenStable();
    const cancelBtn = Array.from(s.fixture.nativeElement.querySelectorAll('button')).find((b) =>
      (b as HTMLElement).textContent?.includes('Cancel Unpaid Order'),
    ) as HTMLButtonElement;
    cancelBtn.click();
    await s.fixture.whenStable();

    expect(s.toast.warning).toHaveBeenCalledWith(
      'Cancellation unconfirmed',
      expect.any(String),
      { dedupeKey: 'order-cancel-unconfirmed-55' },
    );

    orderApi.getOrderById.mockReturnValue(
      of(makeOrder({ orderStatus: 'CANCELLED', inventoryStatus: 'RELEASED' })),
    );
    const refreshBtn = Array.from(s.fixture.nativeElement.querySelectorAll('button')).find((b) =>
      (b as HTMLElement).textContent?.includes('Refresh Order Status'),
    ) as HTMLButtonElement;
    refreshBtn.click();
    await s.fixture.whenStable();

    expect(s.toast.dismissByDedupeKey).toHaveBeenCalledWith('order-cancel-unconfirmed-55');
    expect(s.toast.info).toHaveBeenCalledWith(
      'Order cancelled',
      expect.any(String),
      { dedupeKey: 'order-cancelled-55' },
    );
  });

  it('shows invalid-id empty state without calling API when route parameter is invalid', async () => {
    const { fixture, getOrderById } = setup({ initialId: 'invalid-id' });
    await fixture.whenStable();

    expect(getOrderById).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Invalid order identifier');
  });
});
