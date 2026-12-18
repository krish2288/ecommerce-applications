import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { HomeCatalogStore } from '../../data/home-catalog.store';
import { ProductSpotlight } from './product-spotlight';

describe('ProductSpotlight', () => {
  it('resolves ELEC-005 backend product link and falls back cleanly when unmatched', async () => {
    let returnMatch = false;

    TestBed.configureTestingModule({
      imports: [ProductSpotlight],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: CatalogApiService,
          useValue: {
            getTopRatedProducts: () =>
              of(
                returnMatch
                  ? [
                      {
                        id: 5,
                        sku: 'ELEC-005',
                        name: 'Mechanical Gaming Keyboard',
                        description: 'RGB backlit mechanical keyboard with Cherry MX switches',
                        categoryId: 1,
                        categoryName: 'Electronics',
                        brand: 'GamePro',
                        price: 89.99,
                        discountPercentage: 20,
                        finalPrice: 71.99,
                        imageUrl: null,
                        rating: 4.6,
                        status: 'ACTIVE',
                        createdAt: '2026-01-01T00:00:00Z',
                      },
                    ]
                  : [],
              ),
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

    const store = TestBed.inject(HomeCatalogStore);
    store.loadHomeCatalog();

    const fixture = TestBed.createComponent(ProductSpotlight);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('a.spotlight__cta')?.getAttribute('href')).toBe('/catalog');
    expect(el.textContent).not.toContain('₹71.99');

    returnMatch = true;
    store.loadHomeCatalog(true);
    await fixture.whenStable();

    expect(el.querySelector('a.spotlight__cta')?.getAttribute('href')).toBe('/products/5');
    expect(el.textContent).toContain('₹71.99');
    expect(el.textContent).toContain('Mechanical Gaming Keyboard');
  });
});
