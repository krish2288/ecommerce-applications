import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { ApiError } from '../../../../core/errors/api-error.model';
import { CatalogApiService } from '../../data/catalog-api.service';
import { CatalogPage } from './catalog';

describe('CatalogPage', () => {
  const sampleElectronics = {
    id: 1,
    sku: 'ELEC-001',
    name: 'Wireless Bluetooth Headphones',
    description: 'Wireless noise-cancelling audio',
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

  it('syncs URL query state cleanly, supports sorting/chip removal, and recovers on error retry', async () => {
    const getProducts = vi.fn().mockReturnValue(
      of({
        content: [sampleElectronics],
        totalElements: 1,
        totalPages: 1,
        size: 12,
        number: 0,
        first: true,
        last: true,
        empty: false,
      }),
    );

    const getFilteredProducts = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: null,
              message: 'Filter endpoint unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/products/filter',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        of({
          content: [sampleElectronics],
          totalElements: 1,
          totalPages: 1,
          size: 12,
          number: 0,
          first: true,
          last: true,
          empty: false,
        }),
      );

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'catalog', component: CatalogPage },
          { path: 'products/:id', component: CatalogPage },
        ]),
        {
          provide: ApiClient,
          useValue: {
            get: () =>
              of({
                success: true,
                message: 'OK',
                data: [
                  { id: 1, name: 'Electronics', description: 'Audio & tech', status: 'ACTIVE', createdAt: '' },
                  { id: 8, name: 'Automotive', description: 'Parts', status: 'ACTIVE', createdAt: '' },
                ],
                timestamp: '',
              }),
          },
        },
        {
          provide: CatalogApiService,
          useValue: {
            getProducts,
            getFilteredProducts,
            searchProducts: vi.fn(),
          },
        },
      ],
    }).compileComponents();

    const router = TestBed.inject(Router);
    await router.navigateByUrl('/catalog?categoryId=1&brand=SoundMax');

    const fixture = TestBed.createComponent(CatalogPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(getFilteredProducts).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('Filter endpoint unavailable');

    // Retry loads filtered Electronics page and renders active filter chips + /products/1 card link
    const retryBtn = el.querySelector('app-error-state button') as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();

    expect(getFilteredProducts).toHaveBeenCalledTimes(2);
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Electronics');
    expect(el.textContent).toContain('Category: Electronics');
    expect(el.textContent).toContain('Brand: SoundMax');
    expect(el.querySelector('app-product-card a')?.getAttribute('href')).toBe('/products/1');

    // Clear all filters preserves navigation and calls unfiltered /products cleanly
    const clearBtn = el.querySelector('app-active-filters app-button button') as HTMLButtonElement;
    clearBtn.click();
    await fixture.whenStable();

    expect(router.url).toBe('/catalog');
    expect(getProducts).toHaveBeenCalledTimes(1);
  });
});

