import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ProfileStore } from '../../../account/data/profile.store';
import { CartItemDto, CartLoadStatus } from '../../../cart/data/cart.model';
import { CartStore } from '../../../cart/data/cart.store';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { ProductDto } from '../../../catalog/data/product.model';
import { InventoryApiService } from '../../../inventory/data/inventory-api.service';
import { CheckoutPage } from './checkout';

const PRODUCT_1: ProductDto = {
  id: 1,
  sku: 'ELEC-001',
  name: 'Wireless Bluetooth Headphones',
  description: 'Headphones',
  categoryId: 1,
  categoryName: 'Electronics',
  brand: 'SoundMax',
  price: 149.99,
  discountPercentage: 10,
  finalPrice: 134.99,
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
          },
        },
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
    expect(el.textContent).toContain('$269.98');
    expect(el.textContent).toContain('Complimentary ($0.00)');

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
    expect(el.textContent).toContain('Price changed from $119.99 to $134.99');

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
    expect(deliveryPolicy).toContain('$9.99 under $100.00');
    expect(deliveryPolicy).toContain('Complimentary at $100.00+');
  });
});
