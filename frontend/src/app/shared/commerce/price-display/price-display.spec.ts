import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PriceDisplay } from './price-display';

describe('PriceDisplay', () => {
  it('renders discount original price and badge only when discountPercentage > 0 and finalPrice < price', async () => {
    await TestBed.configureTestingModule({
      imports: [PriceDisplay],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    const fixture = TestBed.createComponent(PriceDisplay);
    fixture.componentRef.setInput('price', 89.99);
    fixture.componentRef.setInput('finalPrice', 71.99);
    fixture.componentRef.setInput('discountPercentage', 20);
    fixture.componentRef.setInput('showBadge', true);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('$71.99');
    expect(el.textContent).toContain('$89.99');
    expect(el.textContent).toContain('-20%');

    fixture.componentRef.setInput('discountPercentage', 0);
    fixture.componentRef.setInput('finalPrice', 89.99);
    await fixture.whenStable();
    expect(el.querySelector('.price-display__original')).toBeNull();
    expect(el.querySelector('.price-display__badge')).toBeNull();
  });
});
