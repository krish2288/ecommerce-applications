import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Pagination } from './pagination';

describe('Pagination', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Pagination],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('hides cleanly on zero pages and shows summary only on single page', async () => {
    const fixture = TestBed.createComponent(Pagination);
    fixture.componentRef.setInput('totalPages', 0);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('nav')).toBeNull();

    fixture.componentRef.setInput('totalPages', 1);
    fixture.componentRef.setInput('totalElements', 8);
    fixture.componentRef.setInput('pageSize', 12);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('nav')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.ui-pagination__summary')?.textContent?.trim()).toBe(
      'Showing 1–8 of 8',
    );
    expect(fixture.nativeElement.querySelector('.ui-pagination__controls')).toBeNull();
  });

  it('maps 0-based pageIndex to 1-based UI labels, disables boundaries, and emits validated changes', async () => {
    const fixture = TestBed.createComponent(Pagination);
    const emitted: number[] = [];
    fixture.componentRef.setInput('pageIndex', 0);
    fixture.componentRef.setInput('totalPages', 10);
    fixture.componentRef.setInput('totalElements', 115);
    fixture.componentRef.setInput('pageSize', 12);
    fixture.componentRef.setInput('maxVisiblePages', 5);
    fixture.componentInstance.pageChange.subscribe((idx) => emitted.push(idx));
    await fixture.whenStable();

    const prevBtn = fixture.nativeElement.querySelector('button[aria-label="Previous page"]') as HTMLButtonElement;
    const nextBtn = fixture.nativeElement.querySelector('button[aria-label="Next page"]') as HTMLButtonElement;
    const page1Btn = fixture.nativeElement.querySelector('button[aria-label="Page 1"]') as HTMLButtonElement;
    const page10Btn = fixture.nativeElement.querySelector('button[aria-label="Page 10"]') as HTMLButtonElement;

    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);
    expect(page1Btn.getAttribute('aria-current')).toBe('page');
    expect(fixture.nativeElement.querySelectorAll('.ui-pagination__ellipsis').length).toBeGreaterThanOrEqual(1);

    page1Btn.click();
    expect(emitted).toEqual([]);

    nextBtn.click();
    page10Btn.click();
    expect(emitted).toEqual([1, 9]);

    fixture.componentRef.setInput('pageIndex', 9);
    await fixture.whenStable();
    expect(nextBtn.disabled).toBe(true);
    expect(prevBtn.disabled).toBe(false);
    expect(fixture.nativeElement.querySelector('.ui-pagination__summary')?.textContent?.trim()).toBe(
      'Showing 109–115 of 115',
    );
  });
});
