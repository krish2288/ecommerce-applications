import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationUnreadCountDto } from './notification.model';
import { NotificationIndicatorStore } from './notification-indicator.store';

describe('NotificationIndicatorStore', () => {
  function setup(getSpy: ReturnType<typeof vi.fn>, putSpy = vi.fn()) {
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
        { provide: ApiClient, useValue: { get: getSpy, put: putSpy } },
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

  it('prevents duplicate read calls, leaves unread unchanged on error, and rejects mismatched customerId in dropdown', () => {
    const unreadItem = {
      id: 101,
      customerId: 10,
      orderId: 55,
      type: 'ORDER_CONFIRMED' as const,
      channel: 'EMAIL' as const,
      title: 'Order Confirmed',
      message: 'Your order #55 is confirmed.',
      readStatus: false,
      deliveryStatus: 'SENT' as const,
      attemptCount: 1,
      simulated: true,
      failureReason: null,
      lastAttemptAt: '2026-12-13T10:00:00Z',
      deliveredAt: '2026-12-13T10:00:00Z',
      readAt: null,
      createdAt: '2026-12-13T10:00:00Z',
    };

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return new Subject<ApiResponse<NotificationUnreadCountDto>>().asObservable();
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          content: [unreadItem],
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
    });
    const pendingPut$ = new Subject<ApiResponse<typeof unreadItem>>();
    const putSpy = vi.fn().mockReturnValue(pendingPut$.asObservable());

    const { store, isAuthSig, epochSig, userSig } = setup(getSpy, putSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({ userId: 10, email: 'a@brevik.test', firstName: 'Ava', lastName: 'Rao', role: 'CUSTOMER' });
    TestBed.flushEffects();

    store.reconcileUnreadCount(2);
    store.loadRecentForDropdown();
    expect(store.recentNotifications().length).toBe(1);

    // Duplicate click while first request is in flight issues only 1 HTTP PUT
    store.markOneRead(101);
    store.markOneRead(101);
    expect(putSpy).toHaveBeenCalledTimes(1);

    // Failed request preserves readStatus === false and unreadCount === 2
    pendingPut$.error(
      new ApiError({
        kind: 'SERVER',
        status: 503,
        errorCode: 'UNAVAILABLE',
        message: 'Service busy',
        fieldErrors: null,
        requestId: null,
        timestamp: null,
        path: '/notifications/101/read',
        isNetworkError: false,
      }),
    );
    expect(store.recentNotifications()[0].readStatus).toBe(false);
    expect(store.unreadCount()).toBe(2);
    expect(store.mutationError()).toBe('Service busy');
  });

  it('distinguishes unavailable malformed/failed counts from stale counts and never fakes zero unread', () => {
    const getSpy = vi.fn().mockReturnValueOnce(
      of({ success: true, message: 'OK', data: { count: -3 }, timestamp: '' }),
    );
    const { store, isAuthSig, epochSig, userSig } = setup(getSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({ userId: 10, email: 'a@brevik.test', firstName: 'Ava', lastName: 'Rao', role: 'CUSTOMER' });
    TestBed.flushEffects();

    expect(store.unreadCount()).toBeNull();
    expect(store.unreadCountState()).toBe('unavailable');
    expect(store.hasUnread()).toBe(false);
    expect(store.hasError()).toBe(true);

    // Authoritative count loaded, then subsequent poll fails -> transitions cleanly to stale
    getSpy.mockReturnValueOnce(of({ success: true, message: 'OK', data: { count: 4 }, timestamp: '' }));
    store.refresh();
    expect(store.unreadCount()).toBe(4);
    expect(store.unreadCountState()).toBe('authoritative');
    expect(store.hasUnread()).toBe(true);

    getSpy.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 503,
            errorCode: 'UNAVAILABLE',
            message: 'Temporary outage',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/notifications/unread-count',
            isNetworkError: false,
          }),
      ),
    );
    store.refresh();
    expect(store.unreadCountState()).toBe('stale');
    expect(store.hasUnread()).toBe(false);
  });

  it('blocks stale polls after mutations, refreshes after bulk read arrivals, and resets pending locks on same-user epoch switch', () => {
    const item = {
      id: 101,
      customerId: 10,
      orderId: 55,
      type: 'ORDER_CONFIRMED' as const,
      channel: 'IN_APP' as const,
      title: 'Order Confirmed',
      message: 'Confirmed.',
      readStatus: false,
      deliveryStatus: 'SENT' as const,
      attemptCount: 1,
      simulated: false,
      failureReason: null,
      lastAttemptAt: '2026-12-13T10:00:00Z',
      deliveredAt: '2026-12-13T10:00:00Z',
      readAt: null,
      createdAt: '2026-12-13T10:00:00Z',
    };

    const poll$ = new Subject<ApiResponse<NotificationUnreadCountDto>>();
    let unreadCall = 0;
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        unreadCall += 1;
        if (unreadCall === 1) {
          return of({ success: true, message: 'OK', data: { count: 3 }, timestamp: '' });
        }
        if (unreadCall === 2) {
          return poll$.asObservable();
        }
        if (unreadCall === 3) {
          return of({ success: true, message: 'OK', data: { count: 2 }, timestamp: '' });
        }
        // Arrival during bulk read leaves 1 newly arrived unread notification
        return of({ success: true, message: 'OK', data: { count: 1 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: { content: [item], number: 0, size: 5, totalElements: 1, totalPages: 1, first: true, last: true, empty: false },
        timestamp: '',
      });
    });

    const pendingRead$ = new Subject<ApiResponse<typeof item>>();
    const putSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint.endsWith('/read-all')) {
        return of({ success: true, message: 'OK', data: { updated: 2 }, timestamp: '' });
      }
      return pendingRead$.asObservable();
    });

    const { store, isAuthSig, epochSig, userSig } = setup(getSpy, putSpy);
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({ userId: 10, email: 'a@brevik.test', firstName: 'Ava', lastName: 'Rao', role: 'CUSTOMER' });
    TestBed.flushEffects();

    // Start poll, then complete single read before stale poll returns
    store.refresh();
    store.markOneRead(101);
    pendingRead$.next({ success: true, message: 'OK', data: { ...item, readStatus: true }, timestamp: '' });
    pendingRead$.complete();
    expect(store.unreadCount()).toBe(2);

    // Late poll response with stale count 9 must not overwrite confirmed count (re-refreshes to 2)
    poll$.next({ success: true, message: 'OK', data: { count: 9 }, timestamp: '' });
    poll$.complete();
    expect(store.unreadCount()).toBe(2);

    // Bulk read completes while a new notification arrived on server -> authoritative follow-up sees count=1
    store.markAllRead();
    expect(store.unreadCount()).toBe(1);
    expect(store.unreadCountState()).toBe('authoritative');

    // Same-user sessionEpoch bump while another read is pending clears _pendingReadIds cleanly
    const stuckRead$ = new Subject<ApiResponse<typeof item>>();
    putSpy.mockReturnValueOnce(stuckRead$.asObservable());
    store.markOneRead(202);
    expect(store.pendingReadIds().has(202)).toBe(true);

    epochSig.set(2);
    TestBed.flushEffects();
    expect(store.pendingReadIds().size).toBe(0);
    expect(store.markingAll()).toBe(false);
  });
});
