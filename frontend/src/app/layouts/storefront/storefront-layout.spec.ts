import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../core/api/api-client';
import { AuthUser } from '../../core/auth/auth.model';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { StorefrontLayout } from './storefront-layout';

describe('StorefrontLayout', () => {
  it('renders skip link, loads shared categories once, and keeps mobile and cart drawers mutually exclusive', async () => {
    const getSpy = vi.fn().mockReturnValue(
      of({
        success: true,
        message: 'OK',
        data: [],
        timestamp: '',
      }),
    );

    const isAuthSig = signal(false);
    const epochSig = signal(0);
    const userSig = signal<AuthUser | null>(null);

    await TestBed.configureTestingModule({
      imports: [StorefrontLayout],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => false),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        { provide: AuthService, useValue: { logout: vi.fn() } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(StorefrontLayout);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('a.skip-to-content')?.getAttribute('href')).toBe('#main-content');
    expect(el.querySelector('main#main-content')).toBeTruthy();
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith('/categories');

    // Open mobile navigation, then open cart drawer -> mobile nav must close
    const menuBtn = el.querySelector('.storefront-header__menu-btn') as HTMLButtonElement;
    const bagBtn = el.querySelector('.storefront-header__bag-btn') as HTMLButtonElement;

    menuBtn.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();
    expect(menuBtn.getAttribute('aria-expanded')).toBe('true');
    expect(bagBtn.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.brevik-drawer-pane [role="dialog"]')).toBeTruthy();

    bagBtn.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();
    expect(menuBtn.getAttribute('aria-expanded')).toBe('false');
    expect(bagBtn.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('.brevik-drawer-pane [role="dialog"]')).toBeTruthy();

    fixture.destroy();
    expect(document.querySelector('.brevik-drawer-pane')).toBeNull();
  });
});
