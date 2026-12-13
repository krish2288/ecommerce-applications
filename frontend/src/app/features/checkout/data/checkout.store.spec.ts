import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CartItemDto, CartLoadStatus } from '../../cart/data/cart.model';
import { CartStore } from '../../cart/data/cart.store';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { InventoryDto } from '../../inventory/data/inventory.model';
import { CheckoutStore } from './checkout.store';

function makeProduct(id: number, overrides: Partial<ProductDto> = {}): ProductDto {
  return {
    id,
    sku: `SKU-${id}`,
    name: `Product ${id}`,
    description: 'Description',
    categoryId: 1,
    categoryName: 'Electronics',
    brand: 'BREVIK',
    price: 149.99,
    discountPercentage: 10,
    finalPrice: 134.99,
    imageUrl: null,
    rating: 4.5,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeInventory(productId: number, availableQuantity: number): InventoryDto {
  return {
    id: productId,
    productId,
    sku: `SKU-${productId}`,
    availableQuantity,
    reservedQuantity: 0,
    reorderLevel: 5,
    warehouseLocation: 'WH-01',
    stockStatus: availableQuantity === 0 ? 'OUT_OF_STOCK' : 'IN_STOCK',
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

describe('CheckoutStore', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(options?: {
    cartStatus?: CartLoadStatus;
    cartItems?: CartItemDto[];
    cartUncertain?: boolean;
    getProductById?: ReturnType<typeof vi.fn>;
    getInventoryByProductId?: ReturnType<typeof vi.fn>;
    checkAvailability?: ReturnType<typeof vi.fn>;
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

    const cartStatusSig = signal<CartLoadStatus>(options?.cartStatus ?? 'loaded');
    const cartItemsSig = signal<readonly CartItemDto[]>(options?.cartItems ?? []);
    const cartUncertainSig = signal(options?.cartUncertain ?? false);
    const cartMutatingSig = signal(false);

    const getProductById =
      options?.getProductById ??
      vi.fn().mockImplementation((id: number) => of(makeProduct(id)));
    const getInventoryByProductId =
      options?.getInventoryByProductId ??
      vi.fn().mockImplementation((id: number) => of(makeInventory(id, 20)));
    const checkAvailability =
      options?.checkAvailability ?? vi.fn().mockReturnValue(of(true));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        CheckoutStore,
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
            status: cartStatusSig.asReadonly(),
            items: cartItemsSig.asReadonly(),
            isUncertain: cartUncertainSig.asReadonly(),
            isMutating: cartMutatingSig.asReadonly(),
            errorMessage: signal<string | null>(null).asReadonly(),
            refresh: vi.fn(),
          },
        },
        {
          provide: CatalogApiService,
          useValue: { getProductById },
        },
        {
          provide: InventoryApiService,
          useValue: { getInventoryByProductId, checkAvailability },
        },
      ],
    });

    const store = TestBed.inject(CheckoutStore);
    return {
      store,
      isAuthSig,
      epochSig,
      userSig,
      cartStatusSig,
      cartItemsSig,
      getProductById,
      getInventoryByProductId,
      checkAvailability,
    };
  }

  it('resolves Buy Now independently even if CartStore is in error state and computes readiness cleanly', () => {
    const { store, getProductById } = setup({
      cartStatus: 'error',
      cartItems: [
        {
          id: 1,
          productId: 99,
          productName: 'Unrelated Bag Item',
          productSku: 'SKU-99',
          unitPrice: 50,
          quantity: 1,
          subtotal: 50,
          imageUrl: null,
        },
      ],
    });

    TestBed.flushEffects();
    store.loadIntent({ mode: 'buyNow', productId: 5, quantity: 2 });

    expect(store.status()).toBe('ready');
    expect(store.isBuyNow()).toBe(true);
    expect(store.items().length).toBe(1);
    expect(store.items()[0].productId).toBe(5);
    expect(store.items()[0].quantity).toBe(2);
    expect(getProductById).toHaveBeenCalledWith(5);
    expect(store.pricingEstimate()?.itemsSubtotal).toBe(269.98);
    expect(store.isReadyForOrderSubmission()).toBe(false);

    store.updateShippingAddressState(true, 'Aria Kerr (+15550199), 420 Mercer St, NY');
    expect(store.isReadyForOrderSubmission()).toBe(true);
    expect(store.submissionIntentPreview()).toEqual({
      mode: 'buyNow',
      shippingAddress: 'Aria Kerr (+15550199), 420 Mercer St, NY',
      items: [{ productId: 5, quantity: 2 }],
    });
  });

  it('detects cart price changes, requires explicit acknowledgement, and flags cart drift', () => {
    const cartItem: CartItemDto = {
      id: 11,
      productId: 1,
      productName: 'Headphones',
      productSku: 'ELEC-001',
      unitPrice: 120.0,
      quantity: 1,
      subtotal: 120.0,
      imageUrl: null,
    };

    const { store, cartItemsSig } = setup({
      cartStatus: 'loaded',
      cartItems: [cartItem],
      getProductById: vi.fn().mockReturnValue(of(makeProduct(1, { finalPrice: 134.99 }))),
    });

    TestBed.flushEffects();
    store.loadIntent({ mode: 'cart' });
    store.updateShippingAddressState(true, '420 Mercer Street, NY');

    expect(store.hasPriceChanges()).toBe(true);
    expect(store.priceChangesAcknowledged()).toBe(false);
    expect(store.isReadyForOrderSubmission()).toBe(false);

    store.acknowledgePriceChanges();
    expect(store.isReadyForOrderSubmission()).toBe(true);

    // Mutate cart underneath -> checkout detects drift cleanly and clears stale price acknowledgement
    cartItemsSig.set([{ ...cartItem, quantity: 3 }]);
    TestBed.flushEffects();
    expect(store.cartNeedsRevalidation()).toBe(true);
    expect(store.priceChangesAcknowledged()).toBe(false);
    expect(store.isReadyForOrderSubmission()).toBe(false);

    // Revalidating resets price acknowledgement until shopper explicitly acknowledges again; invalid address edit clears preview
    store.revalidate();
    expect(store.priceChangesAcknowledged()).toBe(false);
    store.updateShippingAddressState(false, '');
    expect(store.isReadyForOrderSubmission()).toBe(false);
    expect(store.submissionIntentPreview()).toBeNull();
  });

  it('surfaces INACTIVE product and 503 inventory outages cleanly without misleading Out of Stock', () => {
    const serviceDown = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Inventory offline',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/inventory/2',
      isNetworkError: false,
    });

    const { store } = setup({
      cartStatus: 'loaded',
      cartItems: [
        {
          id: 1,
          productId: 1,
          productName: 'Retired Product',
          productSku: 'SKU-1',
          unitPrice: 40,
          quantity: 1,
          subtotal: 40,
          imageUrl: null,
        },
        {
          id: 2,
          productId: 2,
          productName: 'Headphones',
          productSku: 'SKU-2',
          unitPrice: 100,
          quantity: 1,
          subtotal: 100,
          imageUrl: null,
        },
      ],
      getProductById: vi
        .fn()
        .mockImplementation((id: number) =>
          of(makeProduct(id, { status: id === 1 ? 'INACTIVE' : 'ACTIVE' })),
        ),
      getInventoryByProductId: vi.fn().mockReturnValue(throwError(() => serviceDown)),
    });

    TestBed.flushEffects();
    store.loadIntent({ mode: 'cart' });

    expect(store.hasBlockingItemIssues()).toBe(true);
    expect(store.hasServiceOutageIssue()).toBe(true);
    expect(store.items()[0].issueKind).toBe('inactive');
    expect(store.items()[1].issueKind).toBe('service-error');
    expect(store.items()[1].issueMessage).not.toContain('Out of stock');
    expect(store.pricingEstimate()).toBeNull();
  });

  it('cancels stale source reads on mode transition and wipes sensitive address on logout/account change', () => {
    const delayedBuyNow$ = new Subject<ProductDto>();
    const getProductById = vi
      .fn()
      .mockReturnValueOnce(delayedBuyNow$.asObservable())
      .mockReturnValue(of(makeProduct(3)));

    const { store, epochSig, userSig, isAuthSig } = setup({
      getProductById,
    });

    TestBed.flushEffects();
    store.loadIntent({ mode: 'buyNow', productId: 1, quantity: 1 });
    store.updateShippingAddressState(true, 'Private Customer Street 123');
    expect(store.status()).toBe('loading');

    // Switch immediately to product 3
    store.loadIntent({ mode: 'buyNow', productId: 3, quantity: 2 });
    expect(store.status()).toBe('ready');
    expect(store.items()[0].productId).toBe(3);

    // Late arrival for product 1 must be discarded
    delayedBuyNow$.next(makeProduct(1));
    expect(store.items()[0].productId).toBe(3);

    // Logout clears items, address, and drafts immediately
    isAuthSig.set(false);
    epochSig.set(2);
    userSig.set(null);
    TestBed.flushEffects();

    expect(store.items().length).toBe(0);
    expect(store.serializedAddress()).toBe('');
    expect(store.addressValid()).toBe(false);
  });
});
