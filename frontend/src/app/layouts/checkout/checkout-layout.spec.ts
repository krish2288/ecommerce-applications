import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { AuthUser } from '../../core/auth/auth.model';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { ToastService } from '../../shared/ui/toast/toast.service';
import { CheckoutLayout } from './checkout-layout';

describe('CheckoutLayout', () => {
  it('renders accessible skip-link targeting focusable main landmark and customer header actions', async () => {
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    TestBed.configureTestingModule({
      imports: [CheckoutLayout],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: AuthService,
          useValue: { logout: vi.fn() },
        },
        {
          provide: ToastService,
          useValue: { info: vi.fn() },
        },
      ],
    });

    const fixture = TestBed.createComponent(CheckoutLayout);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const skipLink = el.querySelector('a.skip-link') as HTMLAnchorElement | null;
    const main = el.querySelector('main#checkout-main') as HTMLElement | null;

    expect(skipLink).toBeTruthy();
    expect(skipLink?.getAttribute('href')).toBe('#checkout-main');
    expect(skipLink?.textContent?.trim()).toBe('Skip to checkout content');
    expect(main).toBeTruthy();
    expect(main?.getAttribute('tabindex')).toBe('-1');

    if (skipLink && main) {
      const focusSpy = vi.spyOn(main, 'focus');
      const clickEvent = new MouseEvent('click', { cancelable: true, bubbles: true });
      skipLink.dispatchEvent(clickEvent);
      expect(clickEvent.defaultPrevented).toBe(true);
      expect(focusSpy).toHaveBeenCalledTimes(1);
    }
  });
});
