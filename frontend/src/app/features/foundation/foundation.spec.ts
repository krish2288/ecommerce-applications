import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Foundation } from './foundation';

describe('Foundation', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Foundation],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('should render BREVIK brand heading and architectural posture chips', async () => {
    const fixture = TestBed.createComponent(Foundation);
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent?.trim()).toBe('BREVIK');
    expect(compiled.querySelector('.foundation-subtitle')?.textContent).toContain(
      'Architectural Commerce — Angular 22 Foundation',
    );
    const chips = Array.from(compiled.querySelectorAll('.foundation-chip')).map((el) =>
      el.textContent?.trim(),
    );
    expect(chips).toEqual([
      'Standalone · Zoneless',
      'Strict TypeScript 6.0',
      'Vitest Ready',
    ]);
  });
});
