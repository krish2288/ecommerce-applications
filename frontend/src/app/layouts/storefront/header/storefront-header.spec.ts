import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { StorefrontHeader } from './storefront-header';

describe('StorefrontHeader', () => {
  function setup() {
    const isAuthSig = signal(false);
    const epochSig = signal(0);
    const userSig = signal<AuthUser | null>(null);
    const logoutSpy = vi.fn(() => {
      isAuthSig.set(false);
      epochSig.update((n) => n + 1);
      userSig.set(null);
    });

    const mockAuthStore = {
      isAuthenticated: computed(() => isAuthSig()),
      isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
      sessionEpoch: epochSig.asReadonly(),
      user: userSig.asReadonly(),
    };

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: 3 }, timestamp: '' });
      }
      if (endpoint === '/notifications') {
        return of({
          success: true,
          message: 'OK',
          data: {
            content: [
              {
                id: 701,
                customerId: 10,
                orderId: 55,
                type: 'ORDER_SHIPPED',
                channel: 'EMAIL',
                title: 'Order Shipped',
                message: 'Your order #55 has shipped.',
                readStatus: false,
                deliveryStatus: 'SENT',
                attemptCount: 1,
                simulated: true,
                failureReason: null,
                lastAttemptAt: '2026-12-13T10:00:00Z',
                deliveredAt: '2026-12-13T10:00:00Z',
                readAt: null,
                createdAt: '2026-12-13T10:00:00Z',
              },
            ],
            number: 0,
            size: 5,
            totalElements: 1,
            totalPages: 1,
            first: true,
            last: true,
            empty: false,
          },
          timestamp: '',
        });
      }
      if (endpoint === '/cart') {
        return of({
          success: true,
          message: 'OK',
          data: { id: 1, customerId: 10, items: [], subtotal: 120, totalItems: 4 },
          timestamp: '',
        });
      }
      return of({ success: true, message: 'OK', data: [], timestamp: '' });
    });

    const putSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/701/read') {
        return of({
          success: true,
          message: 'OK',
          data: {
            id: 701,
            customerId: 10,
            orderId: 55,
            type: 'ORDER_SHIPPED',
            channel: 'EMAIL',
            title: 'Order Shipped',
            message: 'Your order #55 has shipped.',
            readStatus: true,
            deliveryStatus: 'SENT',
            attemptCount: 1,
            simulated: true,
            failureReason: null,
            lastAttemptAt: '2026-12-13T10:00:00Z',
            deliveredAt: '2026-12-13T10:00:00Z',
            readAt: '2026-12-13T10:05:00Z',
            createdAt: '2026-12-13T10:00:00Z',
          },
          timestamp: '',
        });
      }
      return of({ success: true, message: 'OK', data: { updated: 1 }, timestamp: '' });
    });

    TestBed.configureTestingModule({
      imports: [StorefrontHeader],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy, put: putSpy } },
        { provide: AuthStore, useValue: mockAuthStore },
        { provide: AuthService, useValue: { logout: logoutSpy } },
      ],
    });

    const fixture = TestBed.createComponent(StorefrontHeader);
    return { fixture, isAuthSig, epochSig, userSig, logoutSpy, getSpy, putSpy };
  }

  it('shows verified shipping copy and guest Sign In CTA when unauthenticated', async () => {
    const { fixture } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Complimentary shipping on orders ₹1,999+');
    expect(el.textContent).toContain('₹99.00 flat standard shipping');
    expect(el.querySelector('.storefront-header__signin-link')?.getAttribute('aria-label')).toBe(
      'Sign in',
    );
    expect(el.querySelectorAll('.storefront-header__badge').length).toBe(0);
  });

  it('shows notification count, bag count, and emits drawer toggles when authenticated', async () => {
    const { fixture, isAuthSig, epochSig, userSig } = setup();
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'admin@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'ADMIN',
    });

    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const bellTrigger = el.querySelector('app-notification-bell-menu button') as HTMLButtonElement;
    expect(bellTrigger).toBeTruthy();
    expect(bellTrigger.getAttribute('aria-label')).toBe('Notifications, 3 unread');

    bellTrigger.click();
    await fixture.whenStable();
    const panel = document.querySelector('.bell-panel') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain('Order Shipped');
    const viewAllLink = panel.querySelector('a[href="/account/notifications"]') as HTMLAnchorElement;
    expect(viewAllLink).toBeTruthy();

    const markReadBtn = panel.querySelector('.bell-panel__action-btn') as HTMLButtonElement;
    markReadBtn.click();
    await fixture.whenStable();
    expect(bellTrigger.getAttribute('aria-label')).toBe('Notifications, 2 unread');

    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(document.querySelector('.bell-panel')).toBeNull();

    const bagBtn = el.querySelector('.storefront-header__bag-btn') as HTMLButtonElement;
    expect(bagBtn.getAttribute('aria-label')).toBe('Shopping bag, 4 items');

    let mobileOpened = false;
    let cartOpened = false;
    fixture.componentInstance.mobileNavRequested.subscribe(() => {
      mobileOpened = true;
    });
    fixture.componentInstance.cartDrawerRequested.subscribe(() => {
      cartOpened = true;
    });

    (el.querySelector('.storefront-header__menu-btn') as HTMLButtonElement).click();
    bagBtn.click();

    expect(mobileOpened).toBe(true);
    expect(cartOpened).toBe(true);
  });

  it('routes cleanly and logs out through the account menu', async () => {
    const { fixture, isAuthSig, epochSig, userSig, logoutSpy } = setup();
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'admin@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'ADMIN',
    });
    await fixture.whenStable();

    const comp = fixture.componentInstance as unknown as {
      accountItems: () => readonly { id: string; label?: string }[];
      handleAccountAction: (item: { id: string; label: string; value: string }) => void;
    };

    expect(comp.accountItems().some((i) => i.id === 'admin')).toBe(true);
    comp.handleAccountAction({ id: 'logout', label: 'Sign Out', value: 'logout' });

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith(['/']);
  });

  it('focuses bell panel on open, restores trigger focus on Escape, and surfaces unavailable count status cleanly', async () => {
    const { fixture, isAuthSig, epochSig, userSig, getSpy } = setup();
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const bellTrigger = el.querySelector('app-notification-bell-menu button') as HTMLButtonElement;
    bellTrigger.focus();
    bellTrigger.click();
    await fixture.whenStable();
    await Promise.resolve();

    const panel = document.querySelector('.bell-panel') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(document.activeElement).toBe(panel);

    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    await Promise.resolve();
    expect(document.activeElement).toBe(bellTrigger);

    // Malformed unread-count must show status-dot / unavailable label instead of numeric pill or 0
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: null, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: [], timestamp: '' });
    });
    epochSig.set(2);
    TestBed.flushEffects();
    await fixture.whenStable();

    expect(bellTrigger.getAttribute('aria-label')).toBe('Notifications, unread count unavailable');
    expect(el.querySelector('.bell-trigger__badge')).toBeNull();
    expect(el.querySelector('.bell-trigger__status-dot')).toBeTruthy();
  });
});
