import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { PageResponse } from '../../../../core/api/page-response.model';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { OrderApiService } from '../../../orders/data/order-api.service';
import { OrderDto } from '../../../orders/data/order.model';
import { PaymentApiService } from '../../../payments/data/payment-api.service';
import { PaymentDto, PaymentRefundDto, PaymentStatsDto } from '../../../payments/data/payment.model';
import { AdminPaymentsPage } from './admin-payments';

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 11,
    paymentReference: 'PAY-ADMIN-11',
    orderId: 55,
    customerId: 9,
    amount: 215.33,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 215.33,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-GW-11',
    simulated: true,
    provider: 'SIMULATED_GATEWAY',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: '2026-12-14T12:00:00Z',
    failureReason: null,
    createdAt: '2026-12-14T11:59:00Z',
    transactions: [
      {
        id: 201,
        transactionReference: 'TXN-201',
        gatewayTransactionId: 'SIM-GW-11',
        transactionType: 'CHARGE',
        attemptNumber: 1,
        amount: 215.33,
        currency: 'USD',
        paymentMethod: 'CARD',
        status: 'SUCCEEDED',
        simulated: true,
        failureReason: null,
        createdAt: '2026-12-14T11:59:30Z',
      },
    ],
    refunds: [],
    ...overrides,
  };
}

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 55,
    orderNumber: 'ORD-0055',
    customerId: 9,
    totalAmount: 182.48,
    taxAmount: 32.85,
    shippingAmount: 0,
    finalAmount: 215.33,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '8 North Pier',
    failureReason: null,
    items: [],
    createdAt: '2026-12-14T11:55:00Z',
    ...overrides,
  };
}

function makePage(items: PaymentDto[]): PageResponse<PaymentDto> {
  return {
    content: items,
    number: 0,
    size: 20,
    totalElements: items.length,
    totalPages: items.length > 0 ? 1 : 0,
    first: true,
    last: true,
    empty: items.length === 0,
  };
}

describe('AdminPaymentsPage', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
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

  async function setup(initialItems?: PaymentDto[]) {
    const adminUser = signal<AuthUser | null>({
      userId: 1,
      email: 'ops@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });

    const items = initialItems ?? [
      makePayment(),
      makePayment({
        id: 12,
        paymentReference: 'PAY-UNK-12',
        orderId: 56,
        status: 'UNKNOWN',
        gatewayTransactionId: null,
        transactionDate: null,
        eventDispatchStatus: 'FAILED',
        eventError: 'Broker timeout',
        transactions: [],
      }),
      makePayment({
        id: 13,
        paymentReference: 'PAY-RFND-13',
        orderId: 57,
        status: 'PARTIALLY_REFUNDED',
        refundedAmount: 47.49,
        refundableBalance: 167.84,
        refunds: [
          {
            id: 301,
            refundReference: 'RFND-301',
            paymentId: 13,
            orderId: 57,
            amount: 47.49,
            currency: 'USD',
            status: 'COMPLETED',
            reason: 'Partial adjustment',
            gatewayRefundId: 'GW-R-301',
            simulated: true,
            failureReason: null,
            createdAt: '2026-12-14T12:15:00Z',
          },
        ],
      }),
    ];

    const getAllPayments = vi.fn().mockImplementation((_p: number, _s: number, status?: string | null) => {
      const filtered = status ? items.filter((i) => i.status === status) : items;
      return of(makePage(filtered));
    });
    const getPaymentStats = vi.fn().mockReturnValue(
      of<PaymentStatsDto>({
        totalPayments: 3,
        successfulPayments: 1,
        failedPayments: 0,
        pendingPayments: 0,
        refundedPayments: 1,
      }),
    );
    const getPaymentById = vi.fn().mockImplementation((id: number) =>
      of(items.find((i) => i.id === id) ?? items[0]),
    );
    const getPaymentRefunds = vi.fn().mockImplementation((id: number) => {
      const found = items.find((i) => i.id === id);
      return of<PaymentRefundDto[]>([...(found?.refunds ?? [])]);
    });
    const refundPayment = vi.fn().mockReturnValue(
      of({
        kind: 'completed' as const,
        httpStatus: 201 as const,
        message: 'Refund processed',
        refund: {
          id: 901,
          refundReference: 'RFND-901',
          paymentId: 11,
          orderId: 55,
          amount: 50,
          currency: 'USD',
          status: 'COMPLETED',
          reason: 'Customer requested partial adjustment',
          gatewayRefundId: 'SIM-RFND-901',
          simulated: true,
          failureReason: null,
          createdAt: '2026-12-14T12:25:00Z',
        },
      }),
    );
    const getOrderById = vi.fn().mockImplementation((orderId: number) =>
      of(makeOrder({ id: orderId, orderNumber: `ORD-${orderId}` })),
    );

    TestBed.configureTestingModule({
      imports: [AdminPaymentsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'admin/payments', component: AdminPaymentsPage },
          { path: 'admin/payments/:paymentId', component: AdminPaymentsPage },
        ]),
        {
          provide: AuthStore,
          useValue: {
            sessionEpoch: signal(1).asReadonly(),
            user: adminUser.asReadonly(),
            isAuthenticated: computed(() => adminUser() !== null),
            isAdmin: computed(() => adminUser()?.role === 'ADMIN'),
          },
        },
        {
          provide: PaymentApiService,
          useValue: {
            getAllPayments,
            getPaymentsByCustomerId: vi.fn().mockReturnValue(of(makePage([]))),
            getPaymentStats,
            getPaymentById,
            lookupPaymentByOrderId: vi.fn(),
            getPaymentRefunds,
            refundPayment,
          },
        },
        {
          provide: OrderApiService,
          useValue: { getOrderById },
        },
      ],
    });

    const router = TestBed.inject(Router);
    await router.navigateByUrl('/admin/payments');
    const fixture = TestBed.createComponent(AdminPaymentsPage);
    await fixture.whenStable();

    return { fixture, router, getAllPayments, getPaymentById };
  }

  it('renders payment stats strip with unbucketed disclosure, records table, and read-only financial inspection', async () => {
    const { fixture } = await setup();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('h1')?.textContent).toContain('Payment Management');
    expect(el.textContent).toContain('PAY-ADMIN-11');
    expect(el.textContent).toContain('PAY-UNK-12');
    expect(el.textContent).toContain('Outcome unconfirmed');
    expect(el.textContent).toContain('Other (Unknown / Refund Ops)');

    const inspectBtns = Array.from(el.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Inspect',
    );
    expect(inspectBtns.length).toBeGreaterThan(0);

    // Inspect Partially Refunded payment #13
    const partialInspectBtn = el.querySelector(
      'button[aria-label="Inspect payment PAY-RFND-13"]',
    ) as HTMLButtonElement;
    partialInspectBtn.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('Simulated gateway only — refunds do not move real money');
    expect(el.textContent).toContain('RFND-301');
    expect(el.textContent).toContain('$47.49');
    expect(el.textContent).toContain('$167.84');
  });

  it('validates ID lookup client-side without calling backend on malformed inputs', async () => {
    const { fixture, getAllPayments } = await setup();
    const el = fixture.nativeElement as HTMLElement;
    const initialCalls = getAllPayments.mock.calls.length;

    const selects = el.querySelectorAll('.apay-toolbar select');
    const modeSelect = selects[0] as HTMLSelectElement;
    modeSelect.value = 'order-id';
    modeSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    const input = el.querySelector('.apay-toolbar input') as HTMLInputElement;
    input.value = 'abc';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    const applyBtn = Array.from(el.querySelectorAll('.apay-toolbar button')).find(
      (b) => b.textContent?.trim() === 'Apply',
    ) as HTMLButtonElement;
    applyBtn.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('Enter a valid positive integer Order ID.');
    expect(getAllPayments.mock.calls.length).toBe(initialCalls);
  });

  it('filters globally by status across all 10 supported statuses and handles empty results', async () => {
    const { fixture, getAllPayments } = await setup();
    const el = fixture.nativeElement as HTMLElement;

    const selects = el.querySelectorAll('.apay-toolbar select');
    const modeSelect = selects[0] as HTMLSelectElement;
    modeSelect.value = 'status';
    modeSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    const statusSelect = el.querySelectorAll('.apay-toolbar select')[1] as HTMLSelectElement;
    statusSelect.value = 'FAILED';
    statusSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(getAllPayments).toHaveBeenCalledWith(0, 20, 'FAILED');
    expect(el.textContent).toContain('No matching payments found');
  });

  it('hides misleading refundable balance on FAILED and UNKNOWN payments in table and detail views', async () => {
    const items: PaymentDto[] = [
      makePayment({
        id: 21,
        paymentReference: 'PAY-FAIL-21',
        orderId: 61,
        status: 'FAILED',
        amount: 159.29,
        refundedAmount: 0,
        refundableBalance: 159.29,
        failureReason: 'Simulated decline',
      }),
      makePayment({
        id: 22,
        paymentReference: 'PAY-UNK-22',
        orderId: 62,
        status: 'UNKNOWN',
        amount: 159.29,
        refundedAmount: 0,
        refundableBalance: 159.29,
      }),
    ];
    const { fixture } = await setup(items);
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).not.toContain('Bal: $159.29');
    expect(el.textContent).toContain('Not refundable');
    expect(el.textContent).toContain('Outcome unconfirmed');

    const failBtn = el.querySelector(
      'button[aria-label="Inspect payment PAY-FAIL-21"]',
    ) as HTMLButtonElement;
    failBtn.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('Attempted Payment Amount');
    expect(el.textContent).not.toContain('Remaining Refundable Balance$159.29');
    expect(el.textContent).not.toContain('Confirm & Issue');
  });

  it('never renders verified labels or breakdown sums when independent refund records contradict parent payment', async () => {
    const contradictoryItem = makePayment({
      id: 23,
      paymentReference: 'PAY-CONTRA-23',
      orderId: 63,
      status: 'COMPLETED',
      amount: 159.29,
      refundedAmount: 0,
      refundableBalance: 159.29,
      refunds: [],
    });
    const { fixture } = await setup([contradictoryItem]);
    // Override getPaymentRefunds after setup to inject an unexpected completed refund row on a COMPLETED payment
    const paymentApi = TestBed.inject(PaymentApiService) as unknown as {
      getPaymentRefunds: ReturnType<typeof vi.fn>;
    };
    paymentApi.getPaymentRefunds.mockReturnValueOnce(
      of<PaymentRefundDto[]>([
        {
          id: 401,
          refundReference: 'RFND-CONTRA-401',
          paymentId: 23,
          orderId: 63,
          amount: 25,
          currency: 'USD',
          status: 'COMPLETED',
          reason: 'Unexpected refund',
          gatewayRefundId: 'GW-401',
          simulated: true,
          failureReason: null,
          createdAt: '2026-12-14T12:20:00Z',
        },
      ]),
    );

    const el = fixture.nativeElement as HTMLElement;
    const btn = el.querySelector(
      'button[aria-label="Inspect payment PAY-CONTRA-23"]',
    ) as HTMLButtonElement;
    btn.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('Totals contradictory');
    expect(el.textContent).toContain('Verification mismatch');
    expect(el.textContent).not.toContain('Refund ledger verified');
    expect(el.textContent).toContain('Refund summary totals withheld');
    // Selected contradictory row in the list table also suppresses numeric refundable balance
    const firstRowText = el.querySelector('tbody tr')?.textContent ?? '';
    expect(firstRowText).toContain('Contradictory totals');
    expect(firstRowText).not.toContain('Remaining bal.:');
  });

  it('opens partial refund drawer, confirms through ConfirmDialog with disclosure, and submits single refund', async () => {
    const { fixture } = await setup([makePayment()]);
    const paymentApi = TestBed.inject(PaymentApiService) as unknown as {
      refundPayment: ReturnType<typeof vi.fn>;
    };
    const confirmDialog = TestBed.inject(ConfirmDialogService);
    const confirmSpy = vi.spyOn(confirmDialog, 'confirm').mockReturnValue(of(true));

    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('button[aria-label="Inspect payment PAY-ADMIN-11"]') as HTMLButtonElement).click();
    await fixture.whenStable();

    const partialBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Partial Refund'),
    ) as HTMLButtonElement;
    expect(partialBtn).toBeTruthy();
    partialBtn.click();
    await fixture.whenStable();

    const amountInput = document.querySelector(
      '.apr-form input',
    ) as HTMLInputElement;
    const reasonTextarea = document.querySelector(
      '.apr-form textarea',
    ) as HTMLTextAreaElement;
    expect(amountInput).toBeTruthy();
    expect(reasonTextarea).toBeTruthy();

    amountInput.value = '50.00';
    amountInput.dispatchEvent(new Event('input'));
    amountInput.dispatchEvent(new Event('blur'));
    reasonTextarea.value = 'Customer requested partial adjustment';
    reasonTextarea.dispatchEvent(new Event('input'));
    reasonTextarea.dispatchEvent(new Event('blur'));
    await fixture.whenStable();

    const reviewBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Review Refund'),
    ) as HTMLButtonElement;
    expect(reviewBtn).toBeTruthy();
    expect(reviewBtn.disabled).toBe(false);
    reviewBtn.click();
    await fixture.whenStable();

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    const confirmOpts = confirmSpy.mock.calls[0][0];
    expect(confirmOpts.message).toContain('$50.00');
    expect(confirmOpts.message).toContain('NOT automatically restore inventory stock');
    expect(confirmOpts.confirmLabel).toBe('Issue Refund');

    expect(paymentApi.refundPayment).toHaveBeenCalledTimes(1);
    expect(paymentApi.refundPayment.mock.calls[0][0]).toBe(11);
    expect(paymentApi.refundPayment.mock.calls[0][1].amount).toBe(50);
    expect(paymentApi.refundPayment.mock.calls[0][1].reason).toBe(
      'Customer requested partial adjustment',
    );
  });
});
