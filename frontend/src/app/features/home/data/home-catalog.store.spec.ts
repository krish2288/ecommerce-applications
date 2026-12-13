import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiError } from '../../../core/errors/api-error.model';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';
import { HomeCatalogStore } from './home-catalog.store';

describe('HomeCatalogStore', () => {
  const makeProduct = (id: number, sku: string, categoryName: string): ProductDto => ({
    id,
    sku,
    name: `Product ${sku}`,
    description: 'Description',
    categoryId: 1,
    categoryName,
    brand: 'Brand',
    price: 100,
    discountPercentage: 10,
    finalPrice: 90,
    imageUrl: null,
    rating: 4.5,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00Z',
  });

  it('deduplicates repeated loads, resolves spotlight ELEC-005 and Quiet Study items, and surfaces errors honestly', () => {
    const topRatedProducts = [
      makeProduct(1, 'BK-001', 'Books'),
      makeProduct(2, 'CLO-005', 'Clothing'),
      makeProduct(3, 'ELEC-005', 'Electronics'),
      makeProduct(4, 'HK-001', 'Home & Kitchen'),
    ];
    const catalogPage = {
      content: [
        makeProduct(5, 'ELEC-003', 'Electronics'),
        makeProduct(6, 'SPT-002', 'Sports'),
        makeProduct(7, 'HK-005', 'Home & Kitchen'),
        makeProduct(8, 'BEA-001', 'Beauty'),
      ],
      totalElements: 4,
      totalPages: 1,
      size: 32,
      number: 0,
      first: true,
      last: true,
      empty: false,
    };

    const getTopRatedProducts = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: null,
              message: 'Catalog temporarily unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/products/top-rated',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(of(topRatedProducts));

    const getProducts = vi.fn().mockReturnValue(of(catalogPage));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: CatalogApiService, useValue: { getTopRatedProducts, getProducts } },
      ],
    });

    const store = TestBed.inject(HomeCatalogStore);
    store.loadHomeCatalog();

    expect(store.topRatedStatus()).toBe('error');
    expect(store.topRatedError()).toBe('Catalog temporarily unavailable');
    expect(store.catalogStatus()).toBe('loaded');

    // Retry only failed top-rated slice
    store.loadHomeCatalog();
    expect(getProducts).toHaveBeenCalledTimes(1); // Already loaded, not re-fetched
    expect(getTopRatedProducts).toHaveBeenCalledTimes(2);
    expect(store.topRatedStatus()).toBe('loaded');
    expect(store.spotlightProduct()?.sku).toBe('ELEC-005');
    expect(store.collectionProducts().map((p) => p.sku)).toEqual([
      'ELEC-003',
      'SPT-002',
      'HK-005',
      'BEA-001',
    ]);
    expect(store.studyProducts().some((p) => p.categoryName === 'Books' || p.categoryName === 'Home & Kitchen')).toBe(true);
  });
});
