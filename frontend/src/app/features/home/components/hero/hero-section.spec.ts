import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HeroSection } from './hero-section';

describe('HeroSection', () => {
  it('renders approved local hero image, H1 headline, and primary /catalog link cleanly', async () => {
    await TestBed.configureTestingModule({
      imports: [HeroSection],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(HeroSection);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const h1 = el.querySelector('h1') as HTMLHeadingElement;
    const img = el.querySelector('img.hero__img') as HTMLImageElement;
    const primaryCta = el.querySelector('a.hero__btn--primary') as HTMLAnchorElement;

    expect(h1.textContent?.trim()).toBe('Beyond the Ordinary Everyday');
    expect(img.getAttribute('src')).toBe('/images/home/hero-slate-audio.jpg');
    expect(img.getAttribute('fetchpriority')).toBe('high');
    expect(primaryCta.getAttribute('href')).toBe('/catalog');
  });
});
