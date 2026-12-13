import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ApiClient } from '../../../../core/api/api-client';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { HomePage } from './home';

describe('HomePage', () => {
  it('loads categories and catalog data and renders all six approved storefront sections without duplicate header/footer', async () => {
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ApiClient,
          useValue: {
            get: () =>
              of({
                success: true,
                message: 'OK',
                data: [
                  { id: 1, name: 'Electronics', description: 'Audio & tech', status: 'ACTIVE', createdAt: '' },
                ],
                timestamp: '',
              }),
          },
        },
        {
          provide: CatalogApiService,
          useValue: {
            getTopRatedProducts: () =>
              of([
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
              ]),
            getProducts: () =>
              of({
                content: [],
                totalElements: 0,
                totalPages: 0,
                size: 32,
                number: 0,
                first: true,
                last: true,
                empty: true,
              }),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-hero-section')).toBeTruthy();
    expect(el.querySelector('app-category-bento')).toBeTruthy();
    expect(el.querySelector('app-featured-products')).toBeTruthy();
    expect(el.querySelector('app-product-spotlight')).toBeTruthy();
    expect(el.querySelector('app-lifestyle-editorial')).toBeTruthy();
    expect(el.querySelector('app-product-collection')).toBeTruthy();
    expect(el.querySelector('app-storefront-header')).toBeNull();
    expect(el.querySelector('app-storefront-footer')).toBeNull();
    expect(el.textContent).toContain('Mechanical Gaming Keyboard');
  });
});
