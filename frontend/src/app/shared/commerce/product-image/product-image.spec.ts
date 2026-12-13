import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PRODUCT_FALLBACK_IMAGE } from '../../../features/catalog/data/product.model';
import { ProductImage } from './product-image';

describe('ProductImage', () => {
  it('renders provided src and switches gracefully to local fallback SVG on load error', async () => {
    await TestBed.configureTestingModule({
      imports: [ProductImage],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductImage);
    fixture.componentRef.setInput('src', '/images/products/missing-asset.jpg');
    fixture.componentRef.setInput('alt', 'Sample studio product');
    await fixture.whenStable();

    const img = fixture.nativeElement.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/images/products/missing-asset.jpg');

    img.dispatchEvent(new Event('error'));
    await fixture.whenStable();

    expect(img.getAttribute('src')).toBe(PRODUCT_FALLBACK_IMAGE);
  });
});
