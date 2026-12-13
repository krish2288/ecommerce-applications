import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiError } from '../../../../core/errors/api-error.model';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { StorefrontOverlayService } from '../../../../core/services/storefront-overlay.service';
import { CartStore } from '../../../cart/data/cart.store';
import { InventoryApiService } from '../../../inventory/data/inventory-api.service';
import { InventoryDto } from '../../../inventory/data/inventory.model';
import { CatalogApiService } from '../../data/catalog-api.service';
import { ProductDto } from '../../data/product.model';
import { ProductDetailsPage } from './product-details';

const HEADPHONES: ProductDto = {
  id: 1,
  sku: 'ELEC-001',
  name: 'Wireless Bluetooth Headphones',
  description: 'Studio-tuned noise-cancelling over-ear headphones with 30-hour battery life.',
  categoryId: 1,
  categoryName: 'Electronics',
  brand: 'SoundMax',
  price: 149.99,
  discountPercentage: 10,
  finalPrice: 134.99,
  imageUrl: 'https://placehold.co/400x300',
  rating: 4.5,
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00Z',
};

const SMART_WATCH: ProductDto = {
  id: 2,
  sku: 'ELEC-002',
  name: 'Smart Watch Pro',
  description: 'AMOLED fitness timepiece.',
  categoryId: 1,
  categoryName: 'Electronics',
  brand: 'TechGear',
  price: 299.99,
  discountPercentage: 15,
  finalPrice: 254.99,
  imageUrl: null,
  rating: 4.3,
  status: 'ACTIVE',
  createdAt: '2026-01-02T00:00:00Z',
};

function makeInventory(productId: number, availableQuantity: number): InventoryDto {
  return {
    id: productId,
    productId,
    sku: `SKU-${productId}`,
    availableQuantity,
    reservedQuantity: 0,
    reorderLevel: 5,
    warehouseLocation: 'WH-01',
    stockStatus:
      availableQuantity === 0
        ? 'OUT_OF_STOCK'
        : availableQuantity <= 5
          ? 'LOW_STOCK'
          : 'IN_STOCK',
    updatedAt: '2026-04-12T00:00:00Z',
  };
}

describe('ProductDetailsPage', () => {
  it('renders product, live inventory, specs, related products, activates Add to Bag for customer, and keeps Buy Now disabled', async () => {
    const paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({ id: '1' }));
    const catalogMock = {
      getProductById: vi.fn().mockReturnValue(of(HEADPHONES)),
      getFilteredProducts: vi.fn().mockReturnValue(
        of({
          content: [HEADPHONES, SMART_WATCH],
          totalElements: 2,
          totalPages: 1,
          size: 5,
          number: 0,
          first: true,
          last: true,
          empty: false,
        }),
      ),
    };
    const inventoryMock = {
      getInventoryByProductId: vi.fn().mockReturnValue(of(makeInventory(1, 14))),
      checkAvailability: vi.fn().mockReturnValue(of(true)),
    };
    const addItemSpy = vi.fn().mockResolvedValue({
      ok: true,
      outcome: 'success',
      message: 'Added',
      errorCode: null,
    });

    await TestBed.configureTestingModule({
      imports: [ProductDetailsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        { provide: CatalogApiService, useValue: catalogMock },
        { provide: InventoryApiService, useValue: inventoryMock },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: signal<AuthUser>({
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
            quantityInCart: vi.fn().mockReturnValue(0),
            isAddingProduct: vi.fn().mockReturnValue(false),
            addItem: addItemSpy,
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductDetailsPage);
    const overlay = TestBed.inject(StorefrontOverlayService);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Wireless Bluetooth Headphones');
    expect(el.textContent).toContain('ELEC-001');
    expect(el.textContent).toContain('14 in stock');
    expect(el.textContent).not.toContain('Catalog Status');
    expect(el.textContent).toContain('More in Electronics');
    expect(TestBed.inject(Title).getTitle()).toBe('Wireless Bluetooth Headphones — BREVIK');

    const ctaButtons = Array.from(el.querySelectorAll('.pdp-purchase__actions button')).map(
      (b) => b as HTMLButtonElement,
    );
    expect(ctaButtons.length).toBe(2);
    expect(ctaButtons[0].disabled).toBe(false);
    expect(ctaButtons[1].disabled).toBe(false);

    // Invalid decimal quantity must disable both Add to Bag and Buy Now immediately
    const qtyInput = el.querySelector('app-quantity-selector input') as HTMLInputElement;
    qtyInput.value = '1.5';
    qtyInput.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(ctaButtons[0].disabled).toBe(true);
    expect(ctaButtons[1].disabled).toBe(true);

    // Valid quantity re-enables and submits Add to Bag
    qtyInput.value = '2';
    qtyInput.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(inventoryMock.checkAvailability).toHaveBeenCalledWith(1, 2);
    expect(ctaButtons[0].disabled).toBe(false);
    expect(ctaButtons[1].disabled).toBe(false);

    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    ctaButtons[1].click();
    await fixture.whenStable();
    expect(navSpy).toHaveBeenCalledWith(['/checkout'], {
      queryParams: { mode: 'buyNow', productId: 1, qty: 2 },
    });
    expect(addItemSpy).not.toHaveBeenCalled();

    ctaButtons[0].click();
    await fixture.whenStable();
    await Promise.resolve();
    expect(addItemSpy).toHaveBeenCalledWith(1, 2);
    expect(overlay.cartDrawerOpen()).toBe(true);
  });

  it('redirects guest shoppers on Add to Bag to /auth/login with safe returnUrl and issues zero cart requests', async () => {
    const paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({ id: '1' }));
    const addItemSpy = vi.fn();

    await TestBed.configureTestingModule({
      imports: [ProductDetailsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        {
          provide: CatalogApiService,
          useValue: {
            getProductById: vi.fn().mockReturnValue(of(HEADPHONES)),
            getFilteredProducts: vi.fn().mockReturnValue(
              of({
                content: [],
                totalElements: 0,
                totalPages: 0,
                size: 5,
                number: 0,
                first: true,
                last: true,
                empty: true,
              }),
            ),
          },
        },
        {
          provide: InventoryApiService,
          useValue: {
            getInventoryByProductId: vi.fn().mockReturnValue(of(makeInventory(1, 10))),
            checkAvailability: vi.fn().mockReturnValue(of(true)),
          },
        },
        {
          provide: CartStore,
          useValue: {
            quantityInCart: vi.fn().mockReturnValue(0),
            isAddingProduct: vi.fn().mockReturnValue(false),
            addItem: addItemSpy,
          },
        },
      ],
    }).compileComponents();

    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    const fixture = TestBed.createComponent(ProductDetailsPage);
    await fixture.whenStable();

    const addBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.pdp-purchase__actions button',
    ) as HTMLButtonElement;
    expect(addBtn.disabled).toBe(false);
    addBtn.click();
    await fixture.whenStable();

    expect(addItemSpy).not.toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalledWith(['/auth/login'], {
      queryParams: { returnUrl: '/products/1' },
    });
  });

  it('rejects malformed route IDs without calling Catalog or Inventory APIs', async () => {
    const paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({ id: '-7' }));
    const catalogMock = { getProductById: vi.fn(), getFilteredProducts: vi.fn() };
    const inventoryMock = { getInventoryByProductId: vi.fn(), checkAvailability: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [ProductDetailsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        { provide: CatalogApiService, useValue: catalogMock },
        { provide: InventoryApiService, useValue: inventoryMock },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductDetailsPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Invalid product link');
    expect(catalogMock.getProductById).not.toHaveBeenCalled();
    expect(inventoryMock.getInventoryByProductId).not.toHaveBeenCalled();
  });

  it('shows honest Product Not Found when catalog returns 404 and preservesRetry on 503 inventory failure', async () => {
    const paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({ id: '999999' }));
    const notFound = new ApiError({
      kind: 'NOT_FOUND',
      status: 404,
      errorCode: 'RESOURCE_NOT_FOUND',
      message: 'Product not found',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/products/999999',
      isNetworkError: false,
    });
    const invDown = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Inventory service unavailable',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/inventory/1',
      isNetworkError: false,
    });

    const getProductSpy = vi
      .fn()
      .mockReturnValueOnce(throwError(() => notFound))
      .mockReturnValue(of(HEADPHONES));
    const getInventorySpy = vi
      .fn()
      .mockReturnValueOnce(throwError(() => invDown))
      .mockReturnValueOnce(of(makeInventory(1, 9)));

    await TestBed.configureTestingModule({
      imports: [ProductDetailsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        {
          provide: CatalogApiService,
          useValue: {
            getProductById: getProductSpy,
            getFilteredProducts: vi.fn().mockReturnValue(
              of({
                content: [],
                totalElements: 0,
                totalPages: 0,
                size: 5,
                number: 0,
                first: true,
                last: true,
                empty: true,
              }),
            ),
          },
        },
        {
          provide: InventoryApiService,
          useValue: {
            getInventoryByProductId: getInventorySpy,
            checkAvailability: vi.fn().mockReturnValue(of(true)),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductDetailsPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Product not found');

    paramMap$.next(convertToParamMap({ id: '1' }));
    await fixture.whenStable();
    expect(el.textContent).toContain('Stock Check Unavailable');
    expect(el.textContent).not.toContain('Out of Stock');

    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry Stock Check'),
    );
    retryBtn?.click();
    await fixture.whenStable();
    expect(el.textContent).toContain('9 in stock');
  });
});
