import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../core/api/page-response.model';
import { ApiError } from '../../../core/errors/api-error.model';
import { CatalogApiService } from './catalog-api.service';
import { CatalogQuery } from './catalog-query.model';
import { CatalogStore } from './catalog.store';
import { ProductDto } from './product.model';

function makeProduct(id: number, sku: string, name: string): ProductDto {
  return {
    id,
    sku,
    name,
    description: 'Description',
    categoryId: 1,
    categoryName: 'Electronics',
    brand: 'SoundMax',
    price: 100,
    discountPercentage: 10,
    finalPrice: 90,
    imageUrl: null,
    rating: 4.5,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00Z',
  };
}

function makePage(items: ProductDto[], page = 0, totalElements = items.length, totalPages = 1): PageResponse<ProductDto> {
  return {
    content: items,
    totalElements,
    totalPages,
    size: 12,
    number: page,
    first: page === 0,
    last: page >= totalPages - 1,
    empty: items.length === 0,
  };
}

const DEFAULT_QUERY: CatalogQuery = {
  categoryId: null,
  brand: null,
  minPrice: null,
  maxPrice: null,
  page: 0,
  size: 12,
  sortBy: 'createdAt',
  sortDir: 'desc',
};

describe('CatalogStore', () => {
  it('selects /products vs /products/filter accurately, deduplicates identical queries, and cancels slower responses with switchMap', () => {
    const slowPage$ = new Subject<PageResponse<ProductDto>>();
    const fastPage$ = new Subject<PageResponse<ProductDto>>();

    const getProducts = vi.fn().mockReturnValue(slowPage$.asObservable());
    const getFilteredProducts = vi.fn().mockReturnValue(fastPage$.asObservable());
    const searchProducts = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        CatalogStore,
        {
          provide: CatalogApiService,
          useValue: { getProducts, getFilteredProducts, searchProducts },
        },
      ],
    });

    const store = TestBed.inject(CatalogStore);

    // 1. Unfiltered query calls GET /products
    store.loadCatalog(DEFAULT_QUERY);
    expect(getProducts).toHaveBeenCalledTimes(1);
    expect(store.status()).toBe('loading');

    // Duplicate identical signature while loading does not re-dispatch
    store.loadCatalog({ ...DEFAULT_QUERY });
    expect(getProducts).toHaveBeenCalledTimes(1);

    // 2. Rapid filter change cancels slowPage$ and clears stale metadata
    const filteredQuery: CatalogQuery = { ...DEFAULT_QUERY, categoryId: 1, brand: 'SoundMax' };
    store.loadCatalog(filteredQuery);
    expect(getFilteredProducts).toHaveBeenCalledTimes(1);
    expect(store.items()).toEqual([]);

    // Faster response completes for the latest query
    fastPage$.next(makePage([makeProduct(1, 'ELEC-001', 'Wireless Bluetooth Headphones')]));
    fastPage$.complete();
    expect(store.status()).toBe('loaded');
    expect(store.items()[0]?.sku).toBe('ELEC-001');

    // Late emission from abandoned first observable cannot overwrite newer query results
    slowPage$.next(makePage([makeProduct(99, 'OLD-099', 'Stale Product')]));
    expect(store.items()[0]?.sku).toBe('ELEC-001');
  });

  it('recovers cleanly on retry after error, detects out-of-range page numbers, and skips search API on blank keywords', () => {
    const searchProducts = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: null,
              message: 'Search service unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/products/search',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(of(makePage([makeProduct(5, 'ELEC-005', 'Keyboard')], 4, 2, 1)));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        CatalogStore,
        {
          provide: CatalogApiService,
          useValue: {
            getProducts: vi.fn(),
            getFilteredProducts: vi.fn(),
            searchProducts,
          },
        },
      ],
    });

    const store = TestBed.inject(CatalogStore);

    store.loadSearch({ q: '   ', page: 0, size: 12 });
    expect(searchProducts).not.toHaveBeenCalled();
    expect(store.status()).toBe('idle');

    store.loadSearch({ q: 'keyboard', page: 4, size: 12 });
    expect(store.status()).toBe('error');
    expect(store.errorMessage()).toBe('Search service unavailable');

    store.retry();
    expect(store.status()).toBe('loaded');
    expect(store.outOfRangeTargetPage()).toBe(0);
  });
});

