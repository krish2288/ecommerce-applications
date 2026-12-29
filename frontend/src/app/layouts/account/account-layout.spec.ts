import { ChangeDetectionStrategy, Component, computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

@Component({
  selector: 'app-dummy-account-child',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<p>child</p>',
})
class DummyAccountChild {}
import { firstValueFrom, Observable, of } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser } from '../../core/auth/auth.model';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { authGuard } from '../../core/guards/auth.guard';
import {
  CanDeactivateAccountForm,
  profileUnsavedGuard,
} from '../../features/account/data/profile-unsaved.guard';
import { ConfirmDialogService } from '../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../shared/ui/toast/toast.service';
import { AccountLayout } from './account-layout';

describe('AccountLayout & Account Routing', () => {
  function setup(authenticated = true, role: 'CUSTOMER' | 'ADMIN' = 'CUSTOMER') {
    const isAuthSig = signal(authenticated);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>(
      authenticated
        ? {
            userId: 10,
            email: 'alpha@brevik.test',
            firstName: 'Aria',
            lastName: 'Kerr',
            role,
          }
        : null,
    );
    const logoutSpy = vi.fn(() => {
      isAuthSig.set(false);
      epochSig.update((n) => n + 1);
      userSig.set(null);
    });
    const confirmSpy = vi.fn().mockReturnValue(of(false));
    const toastSpy = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'auth/login', component: AccountLayout },
          { path: '', component: AccountLayout },
          {
            path: 'account',
            canActivate: [authGuard],
            component: AccountLayout,
            children: [
              { path: '', pathMatch: 'full', redirectTo: 'orders' },
              { path: 'orders', component: DummyAccountChild },
              { path: 'orders/:id', component: DummyAccountChild },
              { path: 'profile', canDeactivate: [profileUnsavedGuard], component: DummyAccountChild },
              { path: 'payments', component: DummyAccountChild },
              { path: 'payments/:id', component: DummyAccountChild },
              { path: 'notifications', component: DummyAccountChild },
            ],
          },
        ]),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
            isInitializing: () => false,
            initializeSession: vi.fn(),
            getValidToken: () => (isAuthSig() ? 'valid.jwt.token' : null),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        { provide: AuthService, useValue: { logout: logoutSpy } },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy } },
        { provide: ToastService, useValue: toastSpy },
      ],
    });

    return {
      router: TestBed.inject(Router),
      logoutSpy,
      confirmSpy,
      toastSpy,
      isAuthSig,
    };
  }

  it('redirects guests from /account/orders, /account/orders/55, /account/payments, and /account/payments/12 to login with returnUrl', async () => {
    const { router } = setup(false);
    await router.navigateByUrl('/account/orders');
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Forders');
    await router.navigateByUrl('/account/orders/55');
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Forders%2F55');
    await router.navigateByUrl('/account/payments');
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Fpayments');
    await router.navigateByUrl('/account/payments/12');
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Fpayments%2F12');
    await router.navigateByUrl('/account/notifications');
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Fnotifications');
  });

  it('highlights Payments and updates AccountHeader section label on /account/payments and /account/payments/:id', async () => {
    setup(true, 'CUSTOMER');
    const harness = await RouterTestingHarness.create('/account/payments');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    const paymentsLink = el.querySelector('.account-nav a[href="/account/payments"]') as HTMLAnchorElement;
    expect(paymentsLink.classList.contains('account-nav__link--active')).toBe(true);
    expect(el.textContent).toContain('Payment History');

    await harness.navigateByUrl('/account/payments/42');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    expect(paymentsLink.classList.contains('account-nav__link--active')).toBe(true);
    expect(el.textContent).toContain('Payment Details');
  });

  it('highlights My Orders and updates AccountHeader section label on /account/orders/:id', async () => {
    setup(true, 'CUSTOMER');
    const harness = await RouterTestingHarness.create('/account/orders/55');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    const ordersLink = el.querySelector('.account-nav a[href="/account/orders"]') as HTMLAnchorElement;
    expect(ordersLink.classList.contains('account-nav__link--active')).toBe(true);
    expect(el.textContent).toContain('Order Details');
  });

  it('redirects /account to /account/orders, renders identity without fabricated metrics, highlights active destination, and signs out', async () => {
    const { router, logoutSpy, toastSpy } = setup(true, 'CUSTOMER');
    const harness = await RouterTestingHarness.create('/account');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
    expect(router.url).toBe('/account/orders');

    const el = harness.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Aria Kerr');
    expect(el.textContent).toContain('alpha@brevik.test');
    expect(el.textContent).not.toMatch(/Gold Tier|VIP|Loyalty Points|Lifetime Spend/i);
    expect(el.querySelector('main')).toBeNull();

    const ordersLink = el.querySelector('.account-nav a[href="/account/orders"]') as HTMLAnchorElement;
    expect(ordersLink.classList.contains('account-nav__link--active')).toBe(true);
    expect(ordersLink.getAttribute('aria-current')).toBe('page');
    expect(el.querySelector('a[href="/account/payments"]')?.textContent).not.toContain('Soon');
    expect(el.querySelector('a[href="/account/notifications"]')?.textContent).not.toContain('Soon');
    expect(el.querySelector('a[href="/admin"]')).toBeNull();

    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const signOutBtn = el.querySelector('.account-nav__footer button') as HTMLButtonElement;
    signOutBtn.click();
    harness.detectChanges();
    await harness.fixture.whenStable();

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    // The layout cannot announce a server sign-out before AuthService receives confirmation.
    expect(toastSpy.info).not.toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalledWith(['/']);
  });

  it('respects profileUnsavedGuard confirmation on navigation when profile has unsaved changes', async () => {
    const { router, isAuthSig } = setup(true);
    const dirtyComp: CanDeactivateAccountForm = {
      confirmDeactivateWhenDirty: vi.fn().mockReturnValue(of(false)),
    };

    const blocked = TestBed.runInInjectionContext(() =>
      profileUnsavedGuard(dirtyComp, {} as never, {} as never, {} as never),
    );
    expect(dirtyComp.confirmDeactivateWhenDirty).toHaveBeenCalledTimes(1);
    const allowed = await firstValueFrom(blocked as Observable<boolean>);
    expect(allowed).toBe(false);

    isAuthSig.set(false);
    const allowedAfterLogout = TestBed.runInInjectionContext(() =>
      profileUnsavedGuard(dirtyComp, {} as never, {} as never, {} as never),
    );
    expect(allowedAfterLogout).toBe(true);
    expect(router.url).toBeDefined();
  });
});
