import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CatalogFilterCriteria, CatalogFilters } from './catalog-filters';

describe('CatalogFilters', () => {
  it('validates price ranges, surfaces errors without emitting invalid filters, and emits valid criteria cleanly', async () => {
    await TestBed.configureTestingModule({
      imports: [CatalogFilters],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    const fixture = TestBed.createComponent(CatalogFilters);
    fixture.componentRef.setInput('categories', [
      { id: 1, name: 'Electronics', description: null, status: 'ACTIVE', createdAt: '' },
    ]);
    await fixture.whenStable();

    const emitted: CatalogFilterCriteria[] = [];
    fixture.componentInstance.filtersApply.subscribe((val) => emitted.push(val));

    const el = fixture.nativeElement as HTMLElement;
    const minInput = el.querySelectorAll('input[type="number"]')[0] as HTMLInputElement;
    const maxInput = el.querySelectorAll('input[type="number"]')[1] as HTMLInputElement;
    const brandInput = el.querySelector('input[type="text"]') as HTMLInputElement;
    const form = el.querySelector('form') as HTMLFormElement;

    // Inverted range surfaces error and prevents submission
    minInput.value = '250';
    minInput.dispatchEvent(new Event('input'));
    maxInput.value = '100';
    maxInput.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();

    expect(emitted.length).toBe(0);
    expect(el.textContent).toContain('Minimum price cannot exceed maximum price.');

    // Valid exact brand + 0..150 price emits trimmed criteria
    brandInput.value = ' SoundMax ';
    brandInput.dispatchEvent(new Event('input'));
    minInput.value = '0';
    minInput.dispatchEvent(new Event('input'));
    maxInput.value = '150';
    maxInput.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();

    expect(emitted).toEqual([
      {
        categoryId: null,
        brand: 'SoundMax',
        minPrice: 0,
        maxPrice: 150,
      },
    ]);
  });
});

