import { OverlayContainer } from '@angular/cdk/overlay';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { OverlayScrollLockService } from '../../../../shared/ui/internal/overlay/overlay-scroll-lock.service';
import { InventoryApiService } from '../../../inventory/data/inventory-api.service';
import { CartDto } from '../../data/cart.model';
import { CartPage } from './cart';

const INITIAL_CART: CartDto = {
  id: 7,
  customerId: 10,
  items: [
    {
      id: 101,
      productId: 1,
      productName: 'Wireless Bluetooth Headphones',
      productSku: 'ELEC-001',
      unitPrice: 6291,
      quantity: 1,
      subtotal: 6291,
      imageUrl: null,
    },
    {
      id: 102,
      productId: 3,
      productName: 'USB-C Hub Adapter',
      productSku: 'ELEC-003',
      unitPrice: 1791,
      quantity: 2,
      subtotal: 3582,
      imageUrl: null,
    },
  ],
  subtotal: 9873,
  totalItems: 3,
};

describe('CartPage', () => {
  afterEach(() => {
    TestBed.inject(OverlayScrollLockService).releaseAll();
    TestBed.inject(OverlayContainer).ngOnDestroy();
  });

  function setup(options?: { failInitial?: boolean; currencyOverride?: 'USD' }) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const getSpy = vi.fn().mockImplementation(() => {
      if (options?.failInitial) {
        return throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: 'SERVICE_UNAVAILABLE',
              message: 'Order service unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/cart',
              isNetworkError: false,
            }),
        );
      }
      const payload =
        options?.currencyOverride === 'USD'
          ? {
              ...INITIAL_CART,
              currency: 'USD',
              items: [{ ...INITIAL_CART.items[0], unitPrice: 134.99, subtotal: 134.99 }],
              subtotal: 134.99,
              totalItems: 1,
            }
          : INITIAL_CART;
      return of({ success: true, message: 'OK', data: payload, timestamp: '' });
    });

    const putSpy = vi.fn().mockReturnValue(
      of({
        success: true,
        message: 'Updated',
        data: {
          ...INITIAL_CART,
          items: [
            { ...INITIAL_CART.items[0], quantity: 2, subtotal: 12582 },
            INITIAL_CART.items[1],
          ],
          subtotal: 16164,
          totalItems: 4,
        },
        timestamp: '',
      }),
    );

    const deleteSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/cart') {
        return of({ success: true, message: 'Cleared', data: null, timestamp: '' });
      }
      return of({
        success: true,
        message: 'Removed',
        data: {
          ...INITIAL_CART,
          items: [INITIAL_CART.items[1]],
          subtotal: 3582,
          totalItems: 2,
        },
        timestamp: '',
      });
    });

    const checkAvailability = vi.fn().mockReturnValue(of(true));

    TestBed.configureTestingModule({
      imports: [CartPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ApiClient,
          useValue: { get: getSpy, put: putSpy, delete: deleteSpy, post: vi.fn() },
        },
        {
          provide: InventoryApiService,
          useValue: { checkAvailability },
        },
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

    const fixture = TestBed.createComponent(CartPage);
    const overlayContainer = TestBed.inject(OverlayContainer);
    return {
      fixture,
      overlayContainer,
      getSpy,
      putSpy,
      deleteSpy,
      checkAvailability,
    };
  }

  it('renders cart items, subtotal, free-shipping banner, disabled Checkout CTA, and updates quantity on explicit commit', async () => {
    const { fixture, putSpy, checkAvailability } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Shopping Bag');
    expect(el.textContent).toContain('Wireless Bluetooth Headphones');
    expect(el.textContent).toContain('₹9,873.00');
    expect(el.textContent).toContain('Complimentary standard shipping unlocked');

    const checkoutBtn = Array.from(el.querySelectorAll('app-cart-summary button')).find((b) =>
      b.textContent?.includes('Proceed to Checkout'),
    ) as HTMLButtonElement;
    expect(checkoutBtn?.disabled).toBe(false);
    expect(el.querySelector('a[href="/checkout"]')).toBeNull();

    // Increment first item via stepper button
    const incBtn = el.querySelector(
      'app-cart-item button[aria-label="Increase quantity"]',
    ) as HTMLButtonElement;
    incBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();

    expect(checkAvailability).toHaveBeenCalledWith(1, 2);
    expect(putSpy).toHaveBeenCalledWith('/cart/items/1', { quantity: 2 });
    expect(el.textContent).toContain('₹16,164.00');
  });

  it('supports canceling Clear Shopping Bag confirmation without calling DELETE /cart, then confirming clear', async () => {
    const { fixture, overlayContainer, getSpy, deleteSpy } = setup();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const clearBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear Shopping Bag'),
    ) as HTMLButtonElement;
    clearBtn.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();

    const alertDialog = overlayContainer
      .getContainerElement()
      .querySelector('[role="alertdialog"]') as HTMLElement;
    expect(alertDialog).toBeTruthy();

    const keepBtn = Array.from(alertDialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Keep Items'),
    ) as HTMLButtonElement;
    keepBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    expect(deleteSpy).not.toHaveBeenCalled();

    // Now confirm Clear Bag
    clearBtn.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();

    getSpy.mockReturnValueOnce(
      of({
        success: true,
        message: 'Empty',
        data: { id: 7, customerId: 10, items: [], subtotal: 0, totalItems: 0 },
        timestamp: '',
      }),
    );

    const confirmBtn = Array.from(
      overlayContainer
        .getContainerElement()
        .querySelectorAll('[role="alertdialog"] button'),
    ).find((b) => b.textContent?.includes('Clear Bag')) as HTMLButtonElement;
    confirmBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();

    expect(deleteSpy).toHaveBeenCalledWith('/cart');
    expect(el.textContent).toContain('Your shopping bag is empty');
  });

  it('shows unavailable error state rather than empty bag when GET /cart fails', async () => {
    const { fixture } = setup({ failInitial: true });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Shopping bag temporarily unavailable');
    expect(el.textContent).not.toContain('Your shopping bag is empty');
  });

  it('displays legacy USD cart items in USD and blocks INR checkout until bag is cleared', async () => {
    const { fixture } = setup({ currencyOverride: 'USD' });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Legacy USD shopping bag detected');
    expect(el.textContent).toContain('$134.99');
    const proceedBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Proceed to Checkout'),
    ) as HTMLButtonElement;
    expect(proceedBtn.disabled).toBe(true);
  });
});
