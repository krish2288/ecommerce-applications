import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CartDto } from './cart.model';
import { CartPreviewStore } from './cart-preview.store';

describe('CartPreviewStore', () => {
  function setup(getSpy: ReturnType<typeof vi.fn>) {
    const isAuthSig = signal(false);
    const epochSig = signal(0);
    const userSig = signal<AuthUser | null>(null);

    const mockAuthStore = {
      isAuthenticated: computed(() => isAuthSig()),
      sessionEpoch: epochSig.asReadonly(),
      user: userSig.asReadonly(),
    };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: getSpy } },
        { provide: AuthStore, useValue: mockAuthStore },
      ],
    });

    const store = TestBed.inject(CartPreviewStore);
    return { store, isAuthSig, epochSig, userSig };
  }

  it('does not fetch cart when anonymous', () => {
    const getSpy = vi.fn();
    const { store } = setup(getSpy);
    TestBed.flushEffects();

    store.refresh();

    expect(getSpy).not.toHaveBeenCalled();
    expect(store.status()).toBe('idle');
    expect(store.totalItems()).toBeNull();
  });

  it('loads cart summary on login, uses backend totalItems, ignores stale epoch, and resets on logout without DELETE', () => {
    const first$ = new Subject<ApiResponse<CartDto>>();
    const second$ = new Subject<ApiResponse<CartDto>>();
    const getSpy = vi
      .fn()
      .mockReturnValueOnce(first$.asObservable())
      .mockReturnValueOnce(second$.asObservable());

    const { store, isAuthSig, epochSig, userSig } = setup(getSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'u1@example.com',
      firstName: 'U1',
      lastName: 'One',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    expect(getSpy).toHaveBeenCalledWith('/cart');

    // Change user/epoch before first$ arrives
    epochSig.set(2);
    userSig.set({
      userId: 6,
      email: 'u2@example.com',
      firstName: 'U2',
      lastName: 'Two',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    first$.next({
      success: true,
      message: 'OK',
      data: {
        id: 1,
        customerId: 5,
        items: [],
        subtotal: 500,
        totalItems: 9,
      },
      timestamp: '2026-05-01T00:00:00Z',
    });
    expect(store.cart()).toBeNull();

    second$.next({
      success: true,
      message: 'OK',
      data: {
        id: 2,
        customerId: 6,
        items: [
          {
            id: 100,
            productId: 42,
            productName: 'Monolith Speaker',
            productSku: 'BRV-SPK-01',
            unitPrice: 249.5,
            quantity: 2,
            subtotal: 499,
            imageUrl: null,
          },
        ],
        subtotal: 499,
        totalItems: 2,
      },
      timestamp: '2026-05-01T00:00:01Z',
    });

    expect(store.status()).toBe('loaded');
    expect(store.totalItems()).toBe(2);
    expect(store.subtotal()).toBe(499);
    expect(store.items().length).toBe(1);

    // Logout resets state locally without DELETE call
    isAuthSig.set(false);
    epochSig.set(3);
    userSig.set(null);
    TestBed.flushEffects();

    expect(store.status()).toBe('idle');
    expect(store.cart()).toBeNull();
    expect(store.totalItems()).toBeNull();
  });

  it('captures gateway error state cleanly', () => {
    const getSpy = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'UNAUTHORIZED',
            status: 401,
            errorCode: 'UNAUTHORIZED',
            message: 'Session expired',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/cart',
            isNetworkError: false,
          }),
      ),
    );
    const { store, isAuthSig, epochSig, userSig } = setup(getSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'u1@example.com',
      firstName: 'U1',
      lastName: 'One',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    expect(store.hasError()).toBe(true);
    expect(store.errorMessage()).toBe('Session expired');

    getSpy.mockReturnValueOnce(
      of({
        success: true,
        message: 'OK',
        data: { id: 1, customerId: 5, items: [], subtotal: 0, totalItems: 0 },
        timestamp: '2026-05-01T00:00:02Z',
      }),
    );
    store.refresh();
    expect(store.status()).toBe('loaded');
    expect(store.totalItems()).toBe(0);
  });
});
