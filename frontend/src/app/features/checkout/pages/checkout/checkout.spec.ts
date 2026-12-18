import { HttpHeaders } from '@angular/common/http';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ProfileStore } from '../../../account/data/profile.store';
import { CartApiService } from '../../../cart/data/cart-api.service';
import { CartItemDto, CartLoadStatus } from '../../../cart/data/cart.model';
import { CartStore } from '../../../cart/data/cart.store';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { ProductDto } from '../../../catalog/data/product.model';
import { InventoryApiService } from '../../../inventory/data/inventory-api.service';
import { OrderApiService } from '../../../orders/data/order-api.service';
import { CheckoutPage } from './checkout';

const PRODUCT_1: ProductDto = {
  id: 1,
  sku: 'ELEC-001',
  name: 'Wireless Bluetooth Headphones',
  description: 'Headphones',
  categoryId: 1,
  categoryName: 'Electronics',
  brand: 'SoundMax',
  price: 6990,
  discountPercentage: 10,
  finalPrice: 6291,
  imageUrl: null,
  rating: 4.5,
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00Z',
};

describe('CheckoutPage', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    queryParams?: Record<string, string>;
    cartItems?: CartItemDto[];
    productPriceOverride?: number;
    insufficientStock?: boolean;
  }) {
    const query$ = new BehaviorSubject<ParamMap>(convertToParamMap(options?.queryParams ?? {}));
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const getProductById = vi.fn().mockReturnValue(
      of({
        ...PRODUCT_1,
        finalPrice: options?.productPriceOverride ?? PRODUCT_1.finalPrice,
      }),
    );
    const getInventoryByProductId = vi.fn().mockReturnValue(
      of({
        id: 1,
        productId: 1,
        sku: 'ELEC-001',
        availableQuantity: options?.insufficientStock ? 1 : 25,
        reservedQuantity: 0,
        reorderLevel: 5,
        warehouseLocation: 'WH-1',
        stockStatus: 'IN_STOCK',
        updatedAt: '2026-12-01T00:00:00Z',
      }),
    );
    const checkAvailability = vi
      .fn()
      .mockReturnValue(of(!options?.insufficientStock));

    TestBed.configureTestingModule({
      imports: [CheckoutPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { queryParamMap: query$.asObservable() } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: ProfileStore,
          useValue: {
            profile: signal(null).asReadonly(),
            status: signal('loaded').asReadonly(),
            loadProfile: vi.fn(),
          },
        },
        {
          provide: CartStore,
          useValue: {
            status: signal<CartLoadStatus>('loaded').asReadonly(),
            items: signal<readonly CartItemDto[]>(options?.cartItems ?? []).asReadonly(),
            isUncertain: signal(false).asReadonly(),
            isMutating: signal(false).asReadonly(),
            errorMessage: signal<string | null>(null).asReadonly(),
            refresh: vi.fn(),
            setCheckoutLocked: vi.fn(),
          },
        },
        {
          provide: CartApiService,
          useValue: {
            getCart: vi.fn().mockReturnValue(
              of({ id: 1, customerId: 10, items: options?.cartItems ?? [], subtotal: 0, totalItems: 0 }),
            ),
          },
        },
        {
          provide: OrderApiService,
          useValue: {
            createOrder: vi.fn().mockReturnValue(
              of({
                status: 201,
                headers: new HttpHeaders(),
                requestId: null,
                body: { success: true, message: 'OK', data: { id: 1, customerId: 10 } },
              }),
            ),
            getMyOrders: vi.fn().mockReturnValue(of({ content: [], totalElements: 0 })),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockReturnValue(of(true)) } },
        { provide: CatalogApiService, useValue: { getProductById } },
        {
          provide: InventoryApiService,
          useValue: { getInventoryByProductId, checkAvailability },
        },
      ],
    });

    const fixture = TestBed.createComponent(CheckoutPage);
    return { fixture, query$ };
  }

  it('renders Buy Now checkout independently of cart items and keeps Place Order disabled in Phase 9.8.2', async () => {
    const { fixture } = setup({
      queryParams: { mode: 'buyNow', productId: '1', qty: '2' },
      cartItems: [
        {
          id: 9,
          productId: 99,
          productName: 'Unrelated Bag Product',
          productSku: 'SKU-99',
          unitPrice: 40,
          quantity: 1,
          subtotal: 40,
          imageUrl: null,
        },
      ],
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Direct Purchase Checkout');
    expect(el.textContent).toContain('Wireless Bluetooth Headphones');
    expect(el.textContent).not.toContain('Unrelated Bag Product');
    expect(el.textContent).toContain('₹12,582.00');
    expect(el.textContent).toContain('Complimentary (₹0.00)');

    const placeOrderBtn = Array.from(el.querySelectorAll('app-checkout-summary button')).find((b) =>
      b.textContent?.includes('Place Order'),
    ) as HTMLButtonElement;
    expect(placeOrderBtn?.disabled).toBe(true);
  });

  it('requires price acknowledgement before readiness when cart price differs from live catalog price', async () => {
    const { fixture } = setup({
      cartItems: [
        {
          id: 5,
          productId: 1,
          productName: 'Wireless Bluetooth Headphones',
          productSku: 'ELEC-001',
          unitPrice: 119.99,
          quantity: 1,
          subtotal: 119.99,
          imageUrl: null,
        },
      ],
      productPriceOverride: 134.99,
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Catalog price update detected');
    expect(el.textContent).toContain('Price changed from ₹119.99 to ₹134.99');

    const ackBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Acknowledge Updated Prices'),
    ) as HTMLButtonElement;
    expect(ackBtn).toBeTruthy();
    ackBtn.click();
    await fixture.whenStable();

    expect(el.textContent).not.toContain('Catalog price update detected');
  });

  it('rejects malformed Buy Now URLs with recoverable Invalid checkout link state without falling back to cart', async () => {
    const { fixture } = setup({
      queryParams: { mode: 'buyNow', productId: '0', qty: 'abc' },
      cartItems: [
        {
          id: 5,
          productId: 1,
          productName: 'Wireless Bluetooth Headphones',
          productSku: 'ELEC-001',
          unitPrice: 134.99,
          quantity: 1,
          subtotal: 134.99,
          imageUrl: null,
        },
      ],
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Invalid checkout link');
    expect(el.textContent).not.toContain('Wireless Bluetooth Headphones');
  });

  it('shows pending shipping estimate and shipping policy rather than $9.99 when stock blocks totals', async () => {
    const { fixture } = setup({
      insufficientStock: true,
      cartItems: [
        {
          id: 5,
          productId: 1,
          productName: 'Wireless Bluetooth Headphones',
          productSku: 'ELEC-001',
          unitPrice: 134.99,
          quantity: 2,
          subtotal: 269.98,
          imageUrl: null,
        },
      ],
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const deliveryRate = el.querySelector('.checkout-delivery__rate')?.textContent?.trim();
    const deliveryPolicy = el.querySelector('.checkout-delivery__desc')?.textContent?.trim();
    expect(deliveryRate).toBe('Shipping estimate pending');
    expect(deliveryPolicy).toContain('₹99.00 under ₹1,999.00');
    expect(deliveryPolicy).toContain('Complimentary at ₹1,999.00+');
  });

  it('retains unresolved outcome-unknown recovery banner cleanly even when cart refresh returns empty', async () => {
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
            unitPriceCents: 13499,
          },
        ],
        reviewedEstimateCents: {
          totalItems: 1,
          itemsSubtotalCents: 13499,
          shippingCents: 0,
          taxCents: 2430,
          finalAmountCents: 15929,
        },
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        attemptState: 'outcome-unknown',
        orderId: null,
        orderNumber: null,
        failureMessage: 'We lost connection before confirming your order outcome.',
      }),
    );

    const { fixture } = setup({ cartItems: [] });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Previous Order Outcome Unconfirmed');
    expect(el.textContent).toContain('Retry Order Placement');
    expect(el.textContent).not.toContain('550e8400-e29b-41d4-a716-446655440000');
    expect(el.textContent).not.toContain('Your shopping bag is empty');
  });

  it('hides Discard & Start Over, displays frozen payload details separately, and blocks route/cart edits from clearing ambiguous outcomes', async () => {
    sessionStorage.setItem(
      'brevik.order.submission.v1',
      JSON.stringify({
        version: 1,
        customerId: 10,
        sourceMode: 'buyNow',
        idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
        requestPayload: {
          shippingAddress: 'Aria Kerr (+1 555 010 9900), 420 Mercer Street, NY 10013',
          items: [{ productId: 1, quantity: 1 }],
        },
        reviewedLines: [
          {
            productId: 1,
            sku: 'ELEC-001',
            name: 'Wireless Bluetooth Headphones',
            quantity: 1,
            unitPriceCents: 13499,
          },
        ],
        reviewedEstimateCents: {
          totalItems: 1,
          itemsSubtotalCents: 13499,
          shippingCents: 0,
          taxCents: 2430,
          finalAmountCents: 15929,
        },
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        attemptState: 'outcome-unknown',
        orderId: null,
        orderNumber: null,
        failureMessage: 'We lost connection before confirming your order outcome.',
      }),
    );

    const { fixture, query$ } = setup({
      queryParams: { mode: 'buyNow', productId: '1', qty: '1' },
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Original Submitted Payload (Read-Only)');
    expect(el.textContent).toContain('420 Mercer Street, NY 10013');
    expect(el.textContent).not.toContain('Discard & Start Over');
    expect(el.textContent).toContain('Current shipping form and live catalog/bag items below are locked');

    // Toggling query parameters cannot silently clear an unresolved submission
    query$.next(convertToParamMap({ mode: 'cart' }));
    await fixture.whenStable();
    expect(el.textContent).toContain('Previous Order Outcome Unconfirmed');
    expect(sessionStorage.getItem('brevik.order.submission.v1')).not.toBeNull();
  });
});
