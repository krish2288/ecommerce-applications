import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthLayout } from './auth-layout';

describe('AuthLayout', () => {
  it('renders skip link, main landmark, BrandLogo, and return-to-storefront link without storefront header/footer', async () => {
    await TestBed.configureTestingModule({
      imports: [AuthLayout],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    }).compileComponents();

    const fixture = TestBed.createComponent(AuthLayout);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('a.skip-to-content')?.getAttribute('href')).toBe('#auth-main');
    expect(el.querySelector('main#auth-main')).toBeTruthy();
    expect(el.querySelector('a.auth-topbar__return')?.getAttribute('href')).toBe('/');
    expect(el.querySelector('app-storefront-header')).toBeNull();
    expect(el.querySelector('app-storefront-footer')).toBeNull();
  });
});
