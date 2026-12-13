import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { CartDto } from './cart.model';
import { CartStore } from './cart.store';

function makeCart(customerId: number, qty: number): CartDto {
  return {
    id: 1,
    customerId,
    items:
      qty > 0
        ? [
            {
              id: 10,
              productId: 1,
              productName: 'Wireless Bluetooth Headphones',
              productSku: 'ELEC-001',
              unitPrice: 134.99,
              quantity: qty,
              subtotal: Number((qty * 134.99).toFixed(2)),
              imageUrl: null,
            },
          ]
        : [],
    subtotal: Number((qty * 134.99).toFixed(2)),
    totalItems: qty,
  };
}

describe('CartStore', () => {
  function setup(overrides?: {
    get?: ReturnType<typeof vi.fn>;
    post?: ReturnType<typeof vi.fn>;
    put?: ReturnType<typeof vi.fn>;
    del?: ReturnType<typeof vi.fn>;
    checkAvailability?: ReturnType<typeof vi.fn>;
  }) {
    const isAuthSig = signal(false);
    const epochSig = signal(0);
    const userSig = signal<AuthUser | null>(null);

    const getSpy =
      overrides?.get ??
      vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: makeCart(5, 0), timestamp: '' }));
    const postSpy = overrides?.post ?? vi.fn();
    const putSpy = overrides?.put ?? vi.fn();
    const deleteSpy = overrides?.del ?? vi.fn();
    const checkAvailabilitySpy = overrides?.checkAvailability ?? vi.fn().mockReturnValue(of(true));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ApiClient,
          useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy },
        },
        {
          provide: InventoryApiService,
          useValue: { checkAvailability: checkAvailabilitySpy },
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

    const store = TestBed.inject(CartStore);
    return {
      store,
      isAuthSig,
      epochSig,
      userSig,
      getSpy,
      postSpy,
      putSpy,
      deleteSpy,
      checkAvailabilitySpy,
    };
  }

  it('validates cumulative cart quantity against live stock before POST and rejects duplicates', async () => {
    const postDeferred$ = new Subject<ApiResponse<CartDto>>();
    const checkAvailability = vi.fn().mockReturnValue(of(true));
    const postSpy = vi.fn().mockReturnValue(postDeferred$.asObservable());

    const { store, isAuthSig, epochSig, userSig } = setup({
      get: vi
        .fn()
        .mockReturnValue(of({ success: true, message: 'OK', data: makeCart(5, 4), timestamp: '' })),
      post: postSpy,
      checkAvailability,
    });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'cust@brevik.test',
      firstName: 'Sam',
      lastName: 'K',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    expect(store.quantityInCart(1)).toBe(4);

    // Adding 3 more requires 7 total stock (4 existing + 3 requested)
    const firstAttempt = store.addItem(1, 3);
    const duplicateAttempt = await store.addItem(1, 3);
    expect(duplicateAttempt.ok).toBe(false);
    expect(duplicateAttempt.errorCode).toBe('DUPLICATE_IN_FLIGHT');

    await Promise.resolve();
    expect(checkAvailability).toHaveBeenCalledWith(1, 7);
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith('/cart/items', { productId: 1, quantity: 3 });

    postDeferred$.next({ success: true, message: 'Added', data: makeCart(5, 7), timestamp: '' });
    postDeferred$.complete();
    const res = await firstAttempt;
    expect(res.ok).toBe(true);
    expect(store.totalItems()).toBe(7);

    // Combined quantity exceeding stock prevents POST cleanly
    checkAvailability.mockReturnValueOnce(of(false));
    const blocked = await store.addItem(1, 2);
    expect(blocked.ok).toBe(false);
    expect(blocked.errorCode).toBe('INSUFFICIENT_INVENTORY');
    expect(checkAvailability).toHaveBeenLastCalledWith(1, 9);
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('prevents stale GET responses from overwriting newer mutation snapshots and clears without DELETE on logout', async () => {
    const slowGet$ = new Subject<ApiResponse<CartDto>>();
    const getSpy = vi.fn().mockReturnValueOnce(slowGet$.asObservable());
    const postSpy = vi
      .fn()
      .mockReturnValue(of({ success: true, message: 'OK', data: makeCart(5, 2), timestamp: '' }));
    const deleteSpy = vi.fn();

    const { store, isAuthSig, epochSig, userSig } = setup({
      get: getSpy,
      post: postSpy,
      del: deleteSpy,
    });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'cust@brevik.test',
      firstName: 'Sam',
      lastName: 'K',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    // Emulate already-loaded base before slow refresh
    slowGet$.next({ success: true, message: 'OK', data: makeCart(5, 0), timestamp: '' });
    slowGet$.complete();

    // Start a new background refresh that hangs while a mutation commits
    const delayedRefresh$ = new Subject<ApiResponse<CartDto>>();
    getSpy.mockReturnValueOnce(delayedRefresh$.asObservable());
    store.refresh();

    const addRes = await store.addItem(1, 2);
    expect(addRes.ok).toBe(true);
    expect(store.totalItems()).toBe(2);

    // Late stale GET arrival must be ignored
    delayedRefresh$.next({ success: true, message: 'Stale', data: makeCart(5, 0), timestamp: '' });
    delayedRefresh$.complete();
    expect(store.totalItems()).toBe(2);

    // Logout must clear locally without invoking DELETE /cart
    isAuthSig.set(false);
    epochSig.set(2);
    userSig.set(null);
    TestBed.flushEffects();

    expect(store.cart()).toBeNull();
    expect(store.totalItems()).toBeNull();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('reconciles uncertain transport/gateway failures via single GET /cart without repeating POST', async () => {
    const postError = new ApiError({
      kind: 'NETWORK',
      status: 0,
      errorCode: null,
      message: 'Network interruption',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/cart/items',
      isNetworkError: true,
    });

    const getSpy = vi
      .fn()
      .mockReturnValueOnce(of({ success: true, message: 'OK', data: makeCart(5, 0), timestamp: '' }))
      .mockReturnValueOnce(of({ success: true, message: 'Reconciled', data: makeCart(5, 1), timestamp: '' }));
    const postSpy = vi.fn().mockReturnValue(throwError(() => postError));

    const { store, isAuthSig, epochSig, userSig } = setup({ get: getSpy, post: postSpy });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'cust@brevik.test',
      firstName: 'Sam',
      lastName: 'K',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    const outcome = await store.addItem(1, 1);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(outcome.ok).toBe(false);
    expect(outcome.outcome).toBe('uncertain-reconciled');
    expect(store.totalItems()).toBe(1);
  });

  it('keeps cart state unavailable instead of empty if uncertain reconciliation GET also fails', async () => {
    const gatewayTimeout = new ApiError({
      kind: 'GATEWAY',
      status: 504,
      errorCode: 'GATEWAY_TIMEOUT',
      message: 'Gateway timeout',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/cart/items/1',
      isNetworkError: false,
    });

    const getSpy = vi
      .fn()
      .mockReturnValueOnce(of({ success: true, message: 'OK', data: makeCart(5, 2), timestamp: '' }))
      .mockReturnValueOnce(throwError(() => gatewayTimeout));
    const putSpy = vi.fn().mockReturnValue(throwError(() => gatewayTimeout));

    const { store, isAuthSig, epochSig, userSig } = setup({ get: getSpy, put: putSpy });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'cust@brevik.test',
      firstName: 'Sam',
      lastName: 'K',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    const res = await store.updateQuantity(1, 1);
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe('uncertain-failed');
    expect(store.hasError()).toBe(true);
    expect(store.isUncertain()).toBe(true);
    expect(store.totalItems()).toBeNull();
  });

  it('allows quantity decreases and removals without calling InventoryApiService', async () => {
    const checkAvailability = vi.fn().mockReturnValue(of(true));
    const putSpy = vi
      .fn()
      .mockReturnValue(of({ success: true, message: 'Updated', data: makeCart(5, 1), timestamp: '' }));
    const delSpy = vi
      .fn()
      .mockReturnValue(of({ success: true, message: 'Removed', data: makeCart(5, 0), timestamp: '' }));

    const { store, isAuthSig, epochSig, userSig } = setup({
      get: vi
        .fn()
        .mockReturnValue(of({ success: true, message: 'OK', data: makeCart(5, 3), timestamp: '' })),
      put: putSpy,
      del: delSpy,
      checkAvailability,
    });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'cust@brevik.test',
      firstName: 'Sam',
      lastName: 'K',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    const decRes = await store.updateQuantity(1, 1);
    expect(decRes.ok).toBe(true);
    expect(putSpy).toHaveBeenCalledWith('/cart/items/1', { quantity: 1 });
    expect(checkAvailability).not.toHaveBeenCalled();

    const remRes = await store.removeItem(1);
    expect(remRes.ok).toBe(true);
    expect(delSpy).toHaveBeenCalledWith('/cart/items/1');
    expect(store.items().length).toBe(0);
  });

  it('aborts queued mutations cleanly when the active user logs out or switches accounts', async () => {
    const slowPut$ = new Subject<ApiResponse<CartDto>>();
    const putSpy = vi.fn().mockReturnValue(slowPut$.asObservable());
    const delSpy = vi.fn();

    const { store, isAuthSig, epochSig, userSig } = setup({
      get: vi
        .fn()
        .mockReturnValue(of({ success: true, message: 'OK', data: makeCart(5, 3), timestamp: '' })),
      put: putSpy,
      del: delSpy,
    });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 5,
      email: 'cust1@brevik.test',
      firstName: 'A',
      lastName: 'B',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    const op1Promise = store.updateQuantity(1, 2);
    const op2Promise = store.removeItem(1);

    // Switch session while op1 is pending
    epochSig.set(2);
    userSig.set({
      userId: 99,
      email: 'cust2@brevik.test',
      firstName: 'C',
      lastName: 'D',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    slowPut$.next({ success: true, message: 'Updated', data: makeCart(5, 2), timestamp: '' });
    slowPut$.complete();

    const [r1, r2] = await Promise.all([op1Promise, op2Promise]);
    expect(r1.outcome).toBe('aborted-session');
    expect(r2.outcome).toBe('aborted-session');
    expect(delSpy).not.toHaveBeenCalled();
  });
});
