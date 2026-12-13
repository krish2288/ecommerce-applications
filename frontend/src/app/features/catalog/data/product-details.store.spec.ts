import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiError } from '../../../core/errors/api-error.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { InventoryDto } from '../../inventory/data/inventory.model';
import { CatalogApiService } from './catalog-api.service';
import { parseValidProductId, ProductDetailsStore } from './product-details.store';
import { ProductDto } from './product.model';

function makeProduct(id: number, overrides: Partial<ProductDto> = {}): ProductDto {
  return {
    id,
    sku: `SKU-${id}`,
    name: `Product ${id}`,
    description: `Description for product ${id}`,
    categoryId: 1,
    categoryName: 'Electronics',
    brand: 'BREVIK',
    price: 199.99,
    discountPercentage: 10,
    finalPrice: 179.99,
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
    reservedQuantity: 1,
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

describe('ProductDetailsStore', () => {
  it('validates route product IDs strictly before invoking any backend API', () => {
    expect(parseValidProductId('1')).toBe(1);
    expect(parseValidProductId('42')).toBe(42);
    expect(parseValidProductId('0')).toBeNull();
    expect(parseValidProductId('-5')).toBeNull();
    expect(parseValidProductId('1.5')).toBeNull();
    expect(parseValidProductId('abc')).toBeNull();
    expect(parseValidProductId('99999999999999999')).toBeNull();

    const getProductSpy = vi.fn();
    const getInvSpy = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ProductDetailsStore,
        { provide: CatalogApiService, useValue: { getProductById: getProductSpy } },
        { provide: InventoryApiService, useValue: { getInventoryByProductId: getInvSpy } },
      ],
    });

    const store = TestBed.inject(ProductDetailsStore);
    store.loadByRouteId('invalid-sku');

    expect(store.productStatus()).toBe('invalid-id');
    expect(getProductSpy).not.toHaveBeenCalled();
    expect(getInvSpy).not.toHaveBeenCalled();
  });

  it('loads product, live stock, and same-category related items while excluding self', () => {
    const p1 = makeProduct(1, { name: 'Wireless Bluetooth Headphones' });
    const p2 = makeProduct(2, { name: 'Smart Watch Pro' });
    const p3 = makeProduct(3, { name: 'USB-C Hub', status: 'INACTIVE' });

    const catalogMock = {
      getProductById: vi.fn().mockReturnValue(of(p1)),
      getFilteredProducts: vi.fn().mockReturnValue(
        of({
          content: [p1, p2, p3],
          totalElements: 3,
          totalPages: 1,
          size: 5,
          number: 0,
          first: true,
          last: true,
          empty: false,
        }),
      ),
    };
    const invMock = {
      getInventoryByProductId: vi.fn().mockReturnValue(of(makeInventory(1, 4))),
      checkAvailability: vi.fn().mockImplementation((_id: number, qty: number) => of(qty <= 4)),
    };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ProductDetailsStore,
        { provide: CatalogApiService, useValue: catalogMock },
        { provide: InventoryApiService, useValue: invMock },
      ],
    });

    const store = TestBed.inject(ProductDetailsStore);
    store.loadByRouteId('1');

    expect(store.productStatus()).toBe('loaded');
    expect(store.product()?.name).toBe('Wireless Bluetooth Headphones');
    expect(store.availabilitySummary().kind).toBe('in-stock');
    expect(store.availabilitySummary().headline).toContain('Only 4 remaining');
    expect(store.availabilitySummary().canPurchase).toBe(true);
    expect(store.relatedProducts().map((p) => p.id)).toEqual([2]);

    store.selectQuantity(3);
    expect(invMock.checkAvailability).toHaveBeenCalledWith(1, 3);
    expect(store.availabilitySummary().kind).toBe('in-stock');

    store.selectQuantity(5);
    expect(store.availabilitySummary().kind).toBe('insufficient-quantity');
    expect(store.availabilitySummary().canPurchase).toBe(false);
  });

  it('keeps 503 service-unavailable distinct from 404 inventory-unavailable and out-of-stock', () => {
    const p1 = makeProduct(1);
    const serviceDown = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Inventory service temporarily down',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/inventory/1',
      isNetworkError: false,
    });
    const recordMissing = new ApiError({
      kind: 'NOT_FOUND',
      status: 404,
      errorCode: 'RESOURCE_NOT_FOUND',
      message: 'Inventory not found',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/inventory/1',
      isNetworkError: false,
    });

    const getInventorySpy = vi
      .fn()
      .mockReturnValueOnce(throwError(() => serviceDown))
      .mockReturnValueOnce(throwError(() => recordMissing))
      .mockReturnValueOnce(of(makeInventory(1, 0)));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ProductDetailsStore,
        {
          provide: CatalogApiService,
          useValue: {
            getProductById: vi.fn().mockReturnValue(of(p1)),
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
    });

    const store = TestBed.inject(ProductDetailsStore);
    store.loadByRouteId('1');
    expect(store.productStatus()).toBe('loaded');
    expect(store.availabilitySummary().kind).toBe('service-unavailable');
    expect(store.availabilitySummary().badgeLabel).not.toContain('Out of Stock');

    store.retryInventory();
    expect(store.availabilitySummary().kind).toBe('inventory-unavailable');
    expect(store.availabilitySummary().badgeLabel).not.toContain('Out of Stock');

    store.retryInventory();
    expect(store.availabilitySummary().kind).toBe('out-of-stock');
  });

  it('cancels stale in-flight product responses via switchMap when navigating quickly', () => {
    const first$ = new Subject<ProductDto>();
    const second$ = new Subject<ProductDto>();
    const getProductSpy = vi
      .fn()
      .mockReturnValueOnce(first$.asObservable())
      .mockReturnValueOnce(second$.asObservable());

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ProductDetailsStore,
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
            getInventoryByProductId: vi.fn().mockReturnValue(of(makeInventory(2, 10))),
            checkAvailability: vi.fn().mockReturnValue(of(true)),
          },
        },
      ],
    });

    const store = TestBed.inject(ProductDetailsStore);
    store.loadByRouteId('1');
    store.loadByRouteId('2');

    first$.next(makeProduct(1, { name: 'Stale Product 1' }));
    expect(store.product()).toBeNull();
    expect(store.productStatus()).toBe('loading');

    second$.next(makeProduct(2, { name: 'Fresh Product 2' }));
    expect(store.product()?.id).toBe(2);
    expect(store.product()?.name).toBe('Fresh Product 2');
  });

  it('surfaces INACTIVE catalog items honestly and isolates related-product errors', () => {
    const inactiveProduct = makeProduct(8, { status: 'INACTIVE' });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ProductDetailsStore,
        {
          provide: CatalogApiService,
          useValue: {
            getProductById: vi.fn().mockReturnValue(of(inactiveProduct)),
            getFilteredProducts: vi
              .fn()
              .mockReturnValue(throwError(() => new Error('Related lookup failed'))),
          },
        },
        {
          provide: InventoryApiService,
          useValue: {
            getInventoryByProductId: vi.fn(),
            checkAvailability: vi.fn(),
          },
        },
      ],
    });

    const store = TestBed.inject(ProductDetailsStore);
    store.loadByRouteId('8');

    expect(store.productStatus()).toBe('loaded');
    expect(store.availabilitySummary().kind).toBe('product-unavailable');
    expect(store.availabilitySummary().canPurchase).toBe(false);
    expect(store.relatedStatus()).toBe('error');
  });
});
