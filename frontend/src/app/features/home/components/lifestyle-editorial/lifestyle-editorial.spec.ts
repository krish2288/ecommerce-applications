import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ApiClient } from '../../../../core/api/api-client';
import { CatalogApiService } from '../../../catalog/data/catalog-api.service';
import { CategoryStore } from '../../../catalog/data/category.store';
import { HomeCatalogStore } from '../../data/home-catalog.store';
import { LifestyleEditorial } from './lifestyle-editorial';

describe('LifestyleEditorial', () => {
  it('links to Books category when loaded and renders study catalog shortlist cleanly', async () => {
    TestBed.configureTestingModule({
      imports: [LifestyleEditorial],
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
                data: [{ id: 4, name: 'Books', description: null, status: 'ACTIVE', createdAt: '' }],
                timestamp: '',
              }),
          },
        },
        {
          provide: CatalogApiService,
          useValue: {
            getTopRatedProducts: () => of([]),
            getProducts: () =>
              of({
                content: [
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

    TestBed.inject(CategoryStore).loadCategories();
    TestBed.inject(HomeCatalogStore).loadCatalogPage();

    const fixture = TestBed.createComponent(LifestyleEditorial);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('a.editorial__cta')?.getAttribute('href')).toBe(
      '/catalog?categoryId=4',
    );
    expect(el.querySelector('img.editorial__feature-img')?.getAttribute('src')).toBe(
      '/images/home/quiet-study-editorial.webp',
    );
    expect(el.textContent).toContain('Readable Code Workbook');
  });
});
