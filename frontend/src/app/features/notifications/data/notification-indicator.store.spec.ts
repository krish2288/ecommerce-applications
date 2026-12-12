import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationUnreadCountDto } from './notification.model';
import { NotificationIndicatorStore } from './notification-indicator.store';

describe('NotificationIndicatorStore', () => {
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

    const store = TestBed.inject(NotificationIndicatorStore);
    return { store, isAuthSig, epochSig, userSig };
  }

  it('stays idle for anonymous users without calling API', () => {
    const getSpy = vi.fn();
    const { store } = setup(getSpy);
    TestBed.flushEffects();

    store.refresh();

    expect(getSpy).not.toHaveBeenCalled();
    expect(store.status()).toBe('idle');
    expect(store.unreadCount()).toBeNull();
  });

  it('fetches unread count for authenticated user, ignores stale epoch response, and clears on logout', () => {
    const first$ = new Subject<ApiResponse<NotificationUnreadCountDto>>();
    const second$ = new Subject<ApiResponse<NotificationUnreadCountDto>>();
    const getSpy = vi.fn().mockReturnValueOnce(first$.asObservable()).mockReturnValueOnce(second$.asObservable());

    const { store, isAuthSig, epochSig, userSig } = setup(getSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'a@example.com',
      firstName: 'Ava',
      lastName: 'Rao',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    expect(getSpy).toHaveBeenCalledWith('/notifications/unread-count');
    expect(store.isLoading()).toBe(true);

    // Switch session epoch before first$ emits
    epochSig.set(2);
    userSig.set({
      userId: 20,
      email: 'b@example.com',
      firstName: 'Ben',
      lastName: 'Lin',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    first$.next({
      success: true,
      message: 'OK',
      data: { count: 99 },
      timestamp: '2026-05-01T00:00:00Z',
    });
    expect(store.unreadCount()).toBeNull();

    second$.next({
      success: true,
      message: 'OK',
      data: { count: 4 },
      timestamp: '2026-05-01T00:00:01Z',
    });
    expect(store.status()).toBe('loaded');
    expect(store.unreadCount()).toBe(4);
    expect(store.hasUnread()).toBe(true);

    // Logout resets immediately
    isAuthSig.set(false);
    epochSig.set(3);
    userSig.set(null);
    TestBed.flushEffects();

    expect(store.status()).toBe('idle');
    expect(store.unreadCount()).toBeNull();
  });

  it('surfaces error state cleanly when notification request fails', () => {
    const getSpy = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 500,
            errorCode: 'ERR',
            message: 'Notification service unavailable',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/notifications/unread-count',
            isNetworkError: false,
          }),
      ),
    );
    const { store, isAuthSig, epochSig, userSig } = setup(getSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'a@example.com',
      firstName: 'Ava',
      lastName: 'Rao',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    expect(store.hasError()).toBe(true);
    expect(store.errorMessage()).toBe('Notification service unavailable');
  });
});
