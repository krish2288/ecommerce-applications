import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Skeleton } from './skeleton';

describe('Skeleton', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Skeleton],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('marks decorative placeholders aria-hidden and renders requested line counts', async () => {
    const fixture = TestBed.createComponent(Skeleton);
    fixture.componentRef.setInput('variant', 'line');
    fixture.componentRef.setInput('lines', 3);
    await fixture.whenStable();

    const group = fixture.nativeElement.querySelector('.ui-skeleton-group') as HTMLElement;
    const items = fixture.nativeElement.querySelectorAll('.ui-skeleton');
    expect(group.getAttribute('aria-hidden')).toBe('true');
    expect(items.length).toBe(3);
    expect(items[2].classList).toContain('ui-skeleton--short');
  });

  it('renders square circles cleanly using resolved diameter', async () => {
    const fixture = TestBed.createComponent(Skeleton);
    fixture.componentRef.setInput('variant', 'circle');
    fixture.componentRef.setInput('height', '48px');
    await fixture.whenStable();

    const circle = fixture.nativeElement.querySelector('.ui-skeleton--circle') as HTMLElement;
    expect(circle.style.width).toBe('48px');
    expect(circle.style.height).toBe('48px');
  });
});
