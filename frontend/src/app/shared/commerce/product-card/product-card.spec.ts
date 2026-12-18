import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PRODUCT_FALLBACK_IMAGE, ProductDto } from '../../../features/catalog/data/product.model';
import { ProductCard } from './product-card';

describe('ProductCard', () => {
  it('renders verified name, brand, discount pricing, canonical product link, and no fake stock/Add to Cart claims', async () => {
    const product: ProductDto = {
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
      imageUrl: 'https://placehold.co/400x300/3b82f6/ffffff?text=Keyboard',
      rating: 4.6,
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00Z',
    };

    await TestBed.configureTestingModule({
      imports: [ProductCard],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductCard);
    fixture.componentRef.setInput('product', product);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const anchor = el.querySelector('a.product-card__anchor') as HTMLAnchorElement;
    const img = el.querySelector('img') as HTMLImageElement;

    expect(anchor.getAttribute('href')).toBe('/products/5');
    expect(img.getAttribute('src')).toBe('/images/products/elec-005-keyboard.jpg');
    expect(el.textContent).toContain('GamePro');
    expect(el.textContent).toContain('Mechanical Gaming Keyboard');
    expect(el.textContent).toContain('$71.99');
    expect(el.textContent).toContain('$89.99');
    expect(el.textContent).toContain('-20%');
    expect(el.textContent).not.toContain('Add to Cart');

    // Newly photographed MED-01 SKU overrides placeholder DB URL with verified local studio WebP
    fixture.componentRef.setInput('product', {
      ...product,
      id: 16,
      sku: 'BK-001',
      name: 'Readable Code Workbook',
      brand: 'Brevik Press',
      imageUrl: 'https://placehold.co/400x300',
    });
    await fixture.whenStable();
    expect((el.querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(
      '/images/products/bk-001-readable-code-workbook.webp',
    );

    // Placeholder URL for unmapped SKU still falls back cleanly to local fallback SVG
    fixture.componentRef.setInput('product', {
      ...product,
      id: 999,
      sku: 'UNKNOWN-999',
      imageUrl: 'https://placehold.co/400x300',
    });
    await fixture.whenStable();
    expect((el.querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(
      PRODUCT_FALLBACK_IMAGE,
    );
  });
});
