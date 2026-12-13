import { OverlayContainer } from '@angular/cdk/overlay';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CatalogFilterCriteria } from '../catalog-filters/catalog-filters';
import { MobileFilterDrawer } from './mobile-filter-drawer';

describe('MobileFilterDrawer', () => {
  it('stages draft edits without mutating applied state on cancel and emits criteria on Apply', async () => {
    await TestBed.configureTestingModule({
      imports: [MobileFilterDrawer],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    const overlayContainer = TestBed.inject(OverlayContainer);
    const fixture = TestBed.createComponent(MobileFilterDrawer);
    fixture.componentRef.setInput('categories', [
      { id: 1, name: 'Electronics', description: null, status: 'ACTIVE', createdAt: '' },
      { id: 4, name: 'Books', description: null, status: 'ACTIVE', createdAt: '' },
    ]);
    fixture.componentRef.setInput('categoryId', 1);
    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 15));

    const applied: CatalogFilterCriteria[] = [];
    fixture.componentInstance.applyFilters.subscribe((val) => applied.push(val));

    const overlayEl = overlayContainer.getContainerElement();
    const radioBooks = overlayEl.querySelectorAll('input[type="radio"]')[2] as HTMLInputElement;
    radioBooks.click();
    await fixture.whenStable();

    // Closing without pressing Apply must not emit filter criteria
    let closedCount = 0;
    fixture.componentInstance.openChange.subscribe((next) => {
      if (!next) {
        closedCount += 1;
        fixture.componentRef.setInput('open', false);
      }
    });
    const closeBtn = overlayEl.querySelector('button.ui-drawer__close') as HTMLButtonElement;
    closeBtn.click();
    await fixture.whenStable();
    expect(closedCount).toBe(1);
    expect(applied.length).toBe(0);

    // Reopen drawer -> draft resets back to currently applied categoryId=1
    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 15));

    const reopenedElectronics = overlayEl.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement;
    expect(reopenedElectronics.checked).toBe(true);

    // Apply emits chosen category
    const reopenedBooks = overlayEl.querySelectorAll('input[type="radio"]')[2] as HTMLInputElement;
    reopenedBooks.click();
    await fixture.whenStable();

    const applyBtn = Array.from(overlayEl.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Apply Filters'),
    ) as HTMLButtonElement;
    applyBtn.click();
    await fixture.whenStable();

    expect(applied).toEqual([
      {
        categoryId: 4,
        brand: null,
        minPrice: null,
        maxPrice: null,
      },
    ]);
  });
});
