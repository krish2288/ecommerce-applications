import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { CatalogApiService } from '../../data/catalog-api.service';
import { SearchPage } from './search';

describe('SearchPage', () => {
  it('escapes HTML safely via interpolation, normalizes unsupported filter params, and never sends filter params to /products/search', async () => {
    const searchProducts = vi.fn().mockReturnValue(
      of({
        content: [
          {
            id: 5,
            sku: 'ELEC-005',
            name: 'Mechanical Gaming Keyboard',
            description: 'Tactile switches',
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
        ],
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
          { path: 'catalog', component: SearchPage },
          { path: 'catalog/search', component: SearchPage },
          { path: 'products/:id', component: SearchPage },
        ]),
        {
          provide: CatalogApiService,
          useValue: {
            getProducts: vi.fn(),
            getFilteredProducts: vi.fn(),
            searchProducts,
          },
        },
      ],
    }).compileComponents();

    const router = TestBed.inject(Router);
    await router.navigateByUrl('/catalog/search?q=keyboard&categoryId=1&sortBy=finalPrice');

    const fixture = TestBed.createComponent(SearchPage);
    await fixture.whenStable();

    // Unsupported filter/sort params normalized away cleanly from URL
    expect(router.url).toBe('/catalog/search?q=keyboard');
    expect(searchProducts).toHaveBeenCalledWith('keyboard', 0, 12);

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Mechanical Gaming Keyboard');

    // Safely interpolates XSS-like text without executing markup
    await router.navigateByUrl('/catalog/search?q=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
    await fixture.whenStable();
    expect(el.querySelector('h1 img')).toBeNull();
    expect(el.querySelector('h1')?.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

