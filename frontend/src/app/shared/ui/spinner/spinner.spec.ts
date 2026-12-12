import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Spinner } from './spinner';

describe('Spinner', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Spinner],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('exposes accessible status semantics, size classes, and dark/light surface styling', async () => {
    const fixture = TestBed.createComponent(Spinner);
    fixture.componentRef.setInput('size', 'lg');
    fixture.componentRef.setInput('surface', 'dark');
    fixture.componentRef.setInput('label', 'Checking stock availability');
    await fixture.whenStable();

    const status = fixture.nativeElement.querySelector('[role="status"]') as HTMLElement;
    const spinner = fixture.nativeElement.querySelector('.ui-spinner') as HTMLElement;

    expect(status.getAttribute('aria-label')).toBe('Checking stock availability');
    expect(status.querySelector('.sr-only')?.textContent?.trim()).toBe('Checking stock availability');
    expect(spinner.classList).toContain('ui-spinner--lg');
    expect(spinner.classList).toContain('ui-spinner--dark');
  });
});
