import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, ParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiError } from '../../../../core/errors/api-error.model';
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
  it('renders product, live inventory, specs, related products, and keeps Phase 9.8 CTA honest', async () => {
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
      checkAvailability: vi.fn().mockResolvedValue(true).mockReturnValue(of(true)),
    };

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
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Wireless Bluetooth Headphones');
    expect(el.textContent).toContain('ELEC-001');
    expect(el.textContent).toContain('14 ready for dispatch');
    expect(el.textContent).toContain('More in Electronics');
    expect(el.textContent).toContain('Smart Watch Pro');
    expect(TestBed.inject(Title).getTitle()).toBe('Wireless Bluetooth Headphones — BREVIK');

    const ctaButtons = Array.from(el.querySelectorAll('.pdp-purchase__actions button')).map(
      (b) => b as HTMLButtonElement,
    );
    expect(ctaButtons.length).toBe(2);
    expect(ctaButtons.every((b) => b.disabled)).toBe(true);
    expect(el.querySelector('#pdp-purchase-caption')?.textContent).toContain('Phase 9.8');

    // Step quantity up and verify live check endpoint triggers cleanly
    const incBtn = el.querySelector('button[aria-label="Increase quantity"]') as HTMLButtonElement;
    incBtn.click();
    await fixture.whenStable();
    expect(inventoryMock.checkAvailability).toHaveBeenCalledWith(1, 2);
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
    expect(TestBed.inject(Title).getTitle()).toBe('Invalid Product Link — BREVIK');
  });

  it('shows honest Product Not Found when catalog returns 404', async () => {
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

    await TestBed.configureTestingModule({
      imports: [ProductDetailsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$.asObservable() } },
        {
          provide: CatalogApiService,
          useValue: {
            getProductById: vi.fn().mockReturnValue(throwError(() => notFound)),
            getFilteredProducts: vi.fn(),
          },
        },
        {
          provide: InventoryApiService,
          useValue: { getInventoryByProductId: vi.fn(), checkAvailability: vi.fn() },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductDetailsPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Product not found');
    expect(TestBed.inject(Title).getTitle()).toBe('Product Not Found — BREVIK');
  });

  it('keeps product visible on 503 inventory failure with Retry Stock Check button instead of Out of Stock', async () => {
    const paramMap$ = new BehaviorSubject<ParamMap>(convertToParamMap({ id: '1' }));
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
            getInventoryByProductId: getInventorySpy,
            checkAvailability: vi.fn().mockReturnValue(of(true)),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductDetailsPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Wireless Bluetooth Headphones');
    expect(el.textContent).toContain('Stock Check Unavailable');
    expect(el.textContent).not.toContain('Out of Stock');

    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry Stock Check'),
    );
    expect(retryBtn).toBeTruthy();

    retryBtn?.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('9 ready for dispatch');
  });
});
