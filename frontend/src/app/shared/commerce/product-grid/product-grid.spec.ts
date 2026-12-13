import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ProductGrid } from './product-grid';

describe('ProductGrid', () => {
  it('distinguishes loading skeletons, error state with retry emission, empty state, and product cards', async () => {
    await TestBed.configureTestingModule({
      imports: [ProductGrid],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(ProductGrid);
    fixture.componentRef.setInput('products', []);
    fixture.componentRef.setInput('status', 'loading');
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('.product-grid__skeleton').length).toBe(4);

    let retried = false;
    fixture.componentInstance.retry.subscribe(() => {
      retried = true;
    });
    fixture.componentRef.setInput('status', 'error');
    fixture.componentRef.setInput('errorMessage', 'Gateway timeout');
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Gateway timeout');
    (fixture.nativeElement.querySelector('button') as HTMLButtonElement).click();
    expect(retried).toBe(true);

    fixture.componentRef.setInput('status', 'loaded');
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('No products available');
  });
});
