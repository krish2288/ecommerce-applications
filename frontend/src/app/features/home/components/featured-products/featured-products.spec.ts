import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { HomeCatalogStore } from '../../data/home-catalog.store';
import { FeaturedProducts } from './featured-products';

describe('FeaturedProducts', () => {
  it('displays Top-Rated Selection heading and fetched top-rated cards linking to /products/:id', async () => {
    TestBed.configureTestingModule({
      imports: [FeaturedProducts],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: CatalogApiService,
          useValue: {
            getTopRatedProducts: () =>
              of([
                {
                  id: 16,
                  sku: 'BK-001',
                  name: 'Readable Code Workbook',
                  description: null,
                  categoryId: 4,
                  categoryName: 'Books',
                  brand: 'Brevik Press',
                  price: 39.99,
                  discountPercentage: 10,
                  finalPrice: 35.99,
                  imageUrl: null,
                  rating: 4.8,
                  status: 'ACTIVE',
                  createdAt: '2026-01-01T00:00:00Z',
                },
              ]),
            getProducts: () =>
              of({
                content: [],
                totalElements: 0,
                totalPages: 0,
                size: 12,
                number: 0,
                first: true,
                last: true,
                empty: true,
              }),
          },
        },
      ],
    });

    TestBed.inject(HomeCatalogStore).loadTopRated();

    const fixture = TestBed.createComponent(FeaturedProducts);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Top-Rated Selection');
    expect(el.textContent).toContain('Readable Code Workbook');
    expect(el.querySelector('a[href="/products/16"]')).toBeTruthy();
  });
});
