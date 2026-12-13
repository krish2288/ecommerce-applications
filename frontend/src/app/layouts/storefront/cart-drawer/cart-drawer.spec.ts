import { OverlayContainer } from '@angular/cdk/overlay';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OverlayScrollLockService } from '../../../shared/ui/internal/overlay/overlay-scroll-lock.service';
import { CartDrawer } from './cart-drawer';

describe('CartDrawer', () => {
  afterEach(() => {
    TestBed.inject(OverlayScrollLockService).releaseAll();
    TestBed.inject(OverlayContainer).ngOnDestroy();
  });

  function setup(cartReturnFn: () => unknown) {
    const isAuthSig = signal(false);
    const epochSig = signal(0);
    const userSig = signal<AuthUser | null>(null);

    TestBed.configureTestingModule({
      imports: [CartDrawer],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: vi.fn().mockImplementation(cartReturnFn) } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(CartDrawer);
    const overlayContainer = TestBed.inject(OverlayContainer);
    return { fixture, overlayContainer, isAuthSig, epochSig, userSig };
  }

  it('shows honest Sign In state for guest visitors', async () => {
    const { fixture, overlayContainer } = setup(() => of(null));
    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();

    const panel = overlayContainer.getContainerElement().querySelector('section.ui-drawer') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain('Sign in to view your bag');
    expect(panel.querySelector('a[href="/auth/login"]')).toBeTruthy();

    fixture.destroy();
  });

  it('renders cart items, subtotal, checkout link, and retry recovery on error', async () => {
    let shouldFail = true;
    const { fixture, overlayContainer, isAuthSig, epochSig, userSig } = setup(() => {
      if (shouldFail) {
        return throwError(
          () =>
            new ApiError({
              kind: 'NETWORK',
              status: 0,
              errorCode: null,
              message: 'Gateway connection lost',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/cart',
              isNetworkError: true,
            }),
        );
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          id: 9,
          customerId: 12,
          items: [
            {
              id: 1,
              productId: 40,
              productName: 'Reference DAC',
              productSku: 'BRV-DAC-9',
              unitPrice: 125,
              quantity: 2,
              subtotal: 250,
              imageUrl: null,
            },
          ],
          subtotal: 250,
          totalItems: 2,
        },
        timestamp: '',
      });
    });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 12,
      email: 'shop@brevik.test',
      firstName: 'Sam',
      lastName: 'Lee',
      role: 'CUSTOMER',
    });

    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();

    const panel = overlayContainer.getContainerElement().querySelector('section.ui-drawer') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain('Gateway connection lost');

    shouldFail = false;
    const retryBtn = Array.from(panel.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Refresh Bag') || b.textContent?.includes('Retry'),
    ) as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();

    expect(panel.textContent).toContain('Reference DAC');
    expect(panel.textContent).toContain('$250.00');
    const checkoutBtn = Array.from(panel.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Proceed to Checkout'),
    ) as HTMLButtonElement;
    expect(checkoutBtn?.disabled).toBe(false);
    expect(panel.querySelector('a[href="/checkout"]')).toBeNull();
    expect(panel.querySelector('a[href="/cart"]')).toBeTruthy();

    fixture.destroy();
  });
});
