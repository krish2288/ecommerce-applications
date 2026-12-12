import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from './core/api/api-client';
import { App } from './app';
import { routes } from './app.routes';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter(routes),
        {
          provide: ApiClient,
          useValue: {
            get: vi.fn().mockReturnValue(
              of({ success: true, message: 'OK', data: [], timestamp: '' }),
            ),
          },
        },
      ],
    }).compileComponents();
  });

  it('should create the root shell', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('should render Foundation inside StorefrontLayout at root and keep /auth/login outside shell', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/');
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();
    expect(compiled.querySelector('h1')?.textContent?.trim()).toBe('BREVIK');

    await router.navigateByUrl('/catalog/category/4');
    await fixture.whenStable();
    expect(router.url).toBe('/catalog?categoryId=4');
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();

    await router.navigateByUrl('/auth/login');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/login');
    expect(compiled.querySelector('app-storefront-layout')).toBeFalsy();
  });
});
