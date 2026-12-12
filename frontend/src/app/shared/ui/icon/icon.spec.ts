import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Icon, IconName } from './icon';

describe('Icon', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Icon],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('renders trusted SVG paths with currentColor for every supported icon name', async () => {
    const names: readonly IconName[] = [
      'search',
      'user',
      'cart',
      'menu',
      'close',
      'chevron-left',
      'chevron-right',
      'chevron-down',
      'check',
      'check-circle',
      'alert',
      'info',
      'eye',
      'eye-off',
      'loading',
      'minus',
      'plus',
      'filter',
      'bell',
      'logout',
    ];

    for (const name of names) {
      const fixture = TestBed.createComponent(Icon);
      fixture.componentRef.setInput('name', name);
      await fixture.whenStable();

      const svg = fixture.nativeElement.querySelector('svg.ui-icon') as SVGElement;
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      expect(svg.querySelectorAll('path, circle, rect').length).toBeGreaterThan(0);
    }
  });

  it('is decorative (aria-hidden) by default and switches to role=img when labeled', async () => {
    const fixture = TestBed.createComponent(Icon);
    fixture.componentRef.setInput('name', 'search');
    fixture.componentRef.setInput('size', 'lg');
    await fixture.whenStable();

    const svg = fixture.nativeElement.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('width')).toBe('24');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('role')).toBeNull();

    fixture.componentRef.setInput('label', 'Search catalog');
    await fixture.whenStable();

    expect(svg.getAttribute('aria-hidden')).toBeNull();
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Search catalog');
  });

  it('enables spin class on loading icon cleanly', async () => {
    const fixture = TestBed.createComponent(Icon);
    fixture.componentRef.setInput('name', 'loading');
    fixture.componentRef.setInput('size', 18);
    await fixture.whenStable();

    const svg = fixture.nativeElement.querySelector('svg') as SVGElement;
    expect(svg.classList).toContain('ui-icon--spin');
    expect(svg.getAttribute('width')).toBe('18');
  });
});
