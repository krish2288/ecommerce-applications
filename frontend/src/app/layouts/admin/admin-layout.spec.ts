import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { AuthUser } from '../../core/auth/auth.model';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { AdminLayout } from './admin-layout';

describe('AdminLayout', () => {
  it('renders Obsidian sidebar links, mobile drawer toggle, storefront exit, and shared sign out', async () => {
    const adminUser = signal<AuthUser | null>({
      userId: 1,
      email: 'ops@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });
    const logoutSpy = vi.fn();

    TestBed.configureTestingModule({
      imports: [AdminLayout],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => adminUser() !== null),
            isAdmin: computed(() => adminUser()?.role === 'ADMIN'),
            user: adminUser.asReadonly(),
          },
        },
        { provide: AuthService, useValue: { logout: logoutSpy } },
      ],
    });

    const fixture = TestBed.createComponent(AdminLayout);
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('main#admin-main-content')).toBeTruthy();
    expect(el.querySelector('.admin-sidebar a[href="/admin/overview"]')).toBeTruthy();
    expect(el.querySelector('.admin-sidebar a[href="/admin/products"]')).toBeTruthy();
    expect(
      el.querySelector('.admin-sidebar a[href="/admin/products"] .admin-nav__phase'),
    ).toBeNull();
    expect(
      el.querySelector('.admin-sidebar a[href="/admin/categories"] .admin-nav__phase'),
    ).toBeNull();
    expect(
      el.querySelector('.admin-sidebar a[href="/admin/inventory"] .admin-nav__phase'),
    ).toBeNull();
    expect(
      el.querySelector('.admin-sidebar a[href="/admin/orders"] .admin-nav__phase'),
    ).toBeNull();
    expect(
      el.querySelector('.admin-sidebar a[href="/admin/payments"] .admin-nav__phase'),
    ).toBeNull();
    expect(
      el.querySelector('.admin-sidebar a[href="/admin/notifications"] .admin-nav__phase')?.textContent?.trim(),
    ).toBe('9.14');
    expect(el.querySelector('.admin-sidebar a[href="/admin/categories"]')).toBeTruthy();
    expect(el.querySelector('.admin-sidebar a[href="/admin/inventory"]')).toBeTruthy();
    expect(el.querySelector('.admin-sidebar a[href="/admin/orders"]')).toBeTruthy();
    expect(el.querySelector('.admin-sidebar a[href="/admin/payments"]')).toBeTruthy();
    expect(el.querySelector('.admin-sidebar a[href="/admin/notifications"]')).toBeTruthy();
    expect(el.textContent).toContain('ops@brevik.test');
    expect(el.textContent).toContain('View Storefront');

    const menuBtn = el.querySelector('.admin-topbar__menu-btn') as HTMLButtonElement;
    menuBtn.click();
    await fixture.whenStable();
    expect(menuBtn.getAttribute('aria-expanded')).toBe('true');

    const signOutBtn = el.querySelector('.admin-sidebar__signout-btn') as HTMLButtonElement;
    signOutBtn.click();
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith(['/']);
  });
});
