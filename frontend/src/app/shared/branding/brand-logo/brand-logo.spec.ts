import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BrandLogo, BrandLogoSize, BrandLogoSurface, BrandLogoVariant } from './brand-logo';

@Component({
  standalone: true,
  imports: [BrandLogo],
  template: `
    <app-brand-logo
      [variant]="variant()"
      [surface]="surface()"
      [size]="size()"
      [label]="label()"
      [decorative]="decorative()"
    />
  `,
})
class TestHostComponent {
  readonly variant = signal<BrandLogoVariant>('horizontal');
  readonly surface = signal<BrandLogoSurface>('light');
  readonly size = signal<BrandLogoSize>('md');
  readonly label = signal('BREVIK');
  readonly decorative = signal(false);
}

describe('BrandLogo', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('renders the horizontal BREVIK monogram + wordmark on light surface by default', async () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    await fixture.whenStable();

    const logo = fixture.nativeElement.querySelector('.brand-logo') as HTMLElement;
    const svg = logo.querySelector('svg.brand-logo__mark') as SVGElement;
    const wordmark = logo.querySelector('.brand-logo__wordmark') as HTMLElement;

    expect(logo.classList).toContain('brand-logo--horizontal');
    expect(logo.classList).toContain('brand-logo--light');
    expect(logo.classList).toContain('brand-logo--md');
    expect(logo.getAttribute('role')).toBe('img');
    expect(logo.getAttribute('aria-label')).toBe('BREVIK');
    expect(svg.getAttribute('width')).toBe('28');
    expect(svg.getAttribute('height')).toBe('28');
    expect(svg.querySelector('.brand-logo__monogram')?.getAttribute('d')).toContain('M10 8h7.5');
    expect(wordmark.textContent?.trim()).toBe('BREVIK');
  });

  it('supports compact icon-only mode, dark surface, and responsive sizing', async () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    const host = fixture.componentInstance;

    host.variant.set('compact');
    host.surface.set('dark');
    host.size.set('lg');
    host.label.set('BREVIK Admin');
    await fixture.whenStable();

    const logo = fixture.nativeElement.querySelector('.brand-logo') as HTMLElement;
    const svg = logo.querySelector('svg.brand-logo__mark') as SVGElement;

    expect(logo.classList).toContain('brand-logo--compact');
    expect(logo.classList).toContain('brand-logo--dark');
    expect(logo.classList).toContain('brand-logo--lg');
    expect(logo.getAttribute('aria-label')).toBe('BREVIK Admin');
    expect(svg.getAttribute('width')).toBe('36');
    expect(svg.getAttribute('height')).toBe('36');
    expect(logo.querySelector('.brand-logo__wordmark')).toBeNull();

    host.size.set('sm');
    await fixture.whenStable();
    expect(svg.getAttribute('width')).toBe('24');
  });

  it('switches to aria-hidden when marked decorative and falls back cleanly on blank labels', async () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    const host = fixture.componentInstance;

    host.label.set('   ');
    await fixture.whenStable();

    const logo = fixture.nativeElement.querySelector('.brand-logo') as HTMLElement;
    expect(logo.getAttribute('aria-label')).toBe('BREVIK');

    host.decorative.set(true);
    await fixture.whenStable();
    expect(logo.getAttribute('aria-hidden')).toBe('true');
    expect(logo.getAttribute('role')).toBeNull();
    expect(logo.getAttribute('aria-label')).toBeNull();
  });
});
