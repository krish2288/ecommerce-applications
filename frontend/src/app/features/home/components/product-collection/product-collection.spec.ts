import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { HomeCatalogStore } from '../../data/home-catalog.store';
import { ProductCollection } from './product-collection';

describe('ProductCollection', () => {
  it('renders Latest Catalog Additions grid backed by GET /api/products', async () => {
    TestBed.configureTestingModule({
      imports: [ProductCollection],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: CatalogApiService,
          useValue: {
            getTopRatedProducts: () => of([]),
            getProducts: () =>
              of({
                content: [
                  {
                    id: 3,
                    sku: 'ELEC-003',
                    name: 'USB-C Hub Adapter',
                    description: null,
                    categoryId: 1,
                    categoryName: 'Electronics',
                    brand: 'ConnectPro',
                    price: 49.99,
                    discountPercentage: 5,
                    finalPrice: 47.49,
                    imageUrl: null,
                    rating: 4.1,
                    status: 'ACTIVE',
                    createdAt: '2026-01-01T00:00:00Z',
                  },
                ],
                totalElements: 1,
                totalPages: 1,
                size: 32,
                number: 0,
                first: true,
                last: true,
                empty: false,
              }),
          },
        },
      ],
    });

    TestBed.inject(HomeCatalogStore).loadCatalogPage();

    const fixture = TestBed.createComponent(ProductCollection);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Latest Catalog Additions');
    expect(el.textContent).toContain('USB-C Hub Adapter');
    expect(el.querySelector('a[href="/products/3"]')).toBeTruthy();
  });
});
