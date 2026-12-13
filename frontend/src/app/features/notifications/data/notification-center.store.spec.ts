import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationCenterStore } from './notification-center.store';
import { NotificationIndicatorStore } from './notification-indicator.store';
import { NotificationDto } from './notification.model';

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: 21,
    customerId: 10,
    orderId: 55,
    type: 'ORDER_CONFIRMED',
    channel: 'EMAIL',
    title: 'Order Confirmed',
    message: 'Your order #55 has been confirmed.',
    readStatus: false,
    deliveryStatus: 'SENT',
    attemptCount: 1,
    simulated: true,
    failureReason: null,
    lastAttemptAt: '2026-12-13T11:00:00Z',
    deliveredAt: '2026-12-13T11:00:00Z',
    readAt: null,
    createdAt: '2026-12-13T11:00:00Z',
    attempts: [],
    ...overrides,
  };
}

function makePage(
  items: readonly NotificationDto[],
  overrides: Partial<PageResponse<NotificationDto>> = {},
): PageResponse<NotificationDto> {
  return {
    content: items,
    number: 0,
    size: 20,
    totalElements: items.length,
    totalPages: items.length > 0 ? 1 : 0,
    first: true,
    last: true,
    empty: items.length === 0,
    ...overrides,
  };
}

describe('NotificationCenterStore', () => {
  function setup() {
    const authSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: 1 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: makePage([makeNotification()]),
        timestamp: '',
      });
    });

    const putSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint.endsWith('/read-all')) {
        return of({ success: true, message: 'OK', data: { updated: 1 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: makeNotification({ readStatus: true, readAt: '2026-12-13T11:05:00Z' }),
        timestamp: '',
      });
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        NotificationCenterStore,
        { provide: ApiClient, useValue: { get: getSpy, put: putSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => authSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
      ],
    });

    return {
      store: TestBed.inject(NotificationCenterStore),
      indicatorStore: TestBed.inject(NotificationIndicatorStore),
      authSig,
      epochSig,
      userSig,
      getSpy,
      putSpy,
    };
  }

  it('loads paginated notifications, synchronizes unread counts, and handles out-of-range page recovery', () => {
    const { store, indicatorStore, getSpy } = setup();
    store.loadNotifications({ page: 0, size: 20, type: null, unreadOnly: false });

    expect(store.loadState()).toBe('loaded');
    expect(store.items().length).toBe(1);
    expect(indicatorStore.unreadCount()).toBe(1);

    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: 0 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: makePage([], { number: 4, totalElements: 12, totalPages: 2 }),
        timestamp: '',
      });
    });

    store.loadNotifications({ page: 4, size: 20, type: null, unreadOnly: false });
    expect(store.recoveredQuery()).toEqual({
      page: 1,
      size: 20,
      type: null,
      unreadOnly: false,
    });
  });

  it('rejects cross-customer records fail-closed and prevents duplicate in-flight read mutations', () => {
    const { store, indicatorStore, getSpy, putSpy } = setup();
    getSpy.mockImplementationOnce((endpoint: string) =>
      endpoint === '/notifications/unread-count'
        ? of({ success: true, message: 'OK', data: { count: 1 }, timestamp: '' })
        : of({
            success: true,
            message: 'OK',
            data: makePage([makeNotification({ customerId: 99 })]),
            timestamp: '',
          }),
    );

    store.loadNotifications({ page: 0, size: 20, type: null, unreadOnly: false });
    expect(store.loadState()).toBe('error');
    expect(store.errorStatus()).toBe(403);
    expect(store.items()).toEqual([]);

    // Restore valid record and verify read mutation failure + duplicate lock + success sync
    getSpy.mockImplementation((endpoint: string) =>
      endpoint === '/notifications/unread-count'
        ? of({ success: true, message: 'OK', data: { count: 1 }, timestamp: '' })
        : of({
            success: true,
            message: 'OK',
            data: makePage([makeNotification({ id: 21, readStatus: false })]),
            timestamp: '',
          }),
    );
    store.loadNotifications({ page: 0, size: 20, type: null, unreadOnly: false });

    const inFlightRead$ = new Subject<{ success: true; message: string; data: NotificationDto; timestamp: string }>();
    putSpy.mockReturnValueOnce(inFlightRead$.asObservable());

    store.markAsRead(21);
    store.markAsRead(21);
    expect(putSpy).toHaveBeenCalledTimes(1);

    inFlightRead$.error(
      new ApiError({
        kind: 'GATEWAY',
        status: 503,
        errorCode: 'UNAVAILABLE',
        message: 'Temporary outage',
        fieldErrors: null,
        requestId: null,
        timestamp: null,
        path: '/notifications/21/read',
        isNetworkError: false,
      }),
    );
    expect(store.items()[0].readStatus).toBe(false);
    expect(indicatorStore.unreadCount()).toBe(1);
    expect(store.mutationError()).toBe('Temporary outage');

    store.markAsRead(21);
    expect(store.items()[0].readStatus).toBe(true);
    expect(indicatorStore.unreadCount()).toBe(0);
  });

  it('reconciles concurrent refresh vs markAsRead cleanly and clears state on account switch', () => {
    const { store, indicatorStore, epochSig, userSig, getSpy, putSpy } = setup();
    store.loadNotifications({ page: 0, size: 20, type: null, unreadOnly: false });
    expect(store.items()[0].readStatus).toBe(false);

    const refreshList$ = new Subject<{
      success: true;
      message: string;
      data: PageResponse<NotificationDto>;
      timestamp: string;
    }>();
    getSpy.mockImplementation((endpoint: string) =>
      endpoint === '/notifications/unread-count'
        ? of({ success: true, message: 'OK', data: { count: 0 }, timestamp: '' })
        : refreshList$.asObservable(),
    );

    // Start refresh while list still shows unread on server; complete markAsRead first
    store.refresh();
    store.markAsRead(21);
    expect(store.items()[0].readStatus).toBe(true);

    // Switch refresh mock to updated read item before re-refresh fires when stale refresh emits
    getSpy.mockImplementation((endpoint: string) =>
      endpoint === '/notifications/unread-count'
        ? of({ success: true, message: 'OK', data: { count: 0 }, timestamp: '' })
        : of({
            success: true,
            message: 'OK',
            data: makePage([makeNotification({ id: 21, readStatus: true })]),
            timestamp: '',
          }),
    );

    // Old pre-mutation refresh payload arrives -> store detects mutationVersion mismatch and refreshes cleanly
    refreshList$.next({
      success: true,
      message: 'OK',
      data: makePage([makeNotification({ id: 21, readStatus: false })]),
      timestamp: '',
    });
    refreshList$.complete();

    expect(store.items()[0].readStatus).toBe(true);
    expect(indicatorStore.unreadCount()).toBe(0);

    // Account switch immediately clears items
    putSpy.mockReturnValue(throwError(() => new Error('unused')));
    epochSig.set(2);
    userSig.set({
      userId: 20,
      email: 'beta@brevik.test',
      firstName: 'Ben',
      lastName: 'Lin',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    expect(store.items()).toEqual([]);
    expect(store.loadState()).toBe('idle');
  });

  it('prevents duplicate reads across surfaces, resolves single-vs-bulk races, and ignores stale forkJoin unread counts', () => {
    const { store, indicatorStore, getSpy, putSpy } = setup();
    store.loadNotifications({ page: 0, size: 20, type: null, unreadOnly: false });

    // Start markAsRead from center -> header markOneRead on same ID must not send a second PUT
    const pendingSingle$ = new Subject<{ success: true; message: string; data: NotificationDto; timestamp: string }>();
    putSpy.mockImplementation((endpoint: string) => {
      if (endpoint.endsWith('/read-all')) {
        return of({ success: true, message: 'OK', data: { updated: 2 }, timestamp: '' });
      }
      return pendingSingle$.asObservable();
    });

    store.markAsRead(21);
    indicatorStore.markOneRead(21);
    expect(putSpy).toHaveBeenCalledTimes(1);

    // Bulk read finishes first while a new notification (#22) arrived during bulk read -> refresh sees #22 + count 1
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: 1 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: makePage([makeNotification({ id: 22, readStatus: false })]),
        timestamp: '',
      });
    });

    store.markAllAsRead();
    expect(indicatorStore.unreadCount()).toBe(1);

    // Delayed pre-bulk single read now finishes -> must NOT decrement unreadCount from 1 to 0
    pendingSingle$.next({
      success: true,
      message: 'OK',
      data: makeNotification({ id: 21, readStatus: true }),
      timestamp: '',
    });
    pendingSingle$.complete();
    expect(indicatorStore.unreadCount()).toBe(1);

    // Header mutation while center forkJoin is in flight invalidates stale forkJoin unread count
    const pendingPage$ = new Subject<{ success: true; message: string; data: PageResponse<NotificationDto>; timestamp: string }>();
    let holdPageRequest = true;
    let freshUnreadCount = 5;
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: freshUnreadCount }, timestamp: '' });
      }
      if (holdPageRequest) {
        return pendingPage$.asObservable();
      }
      return of({ success: true, message: 'OK', data: makePage([makeNotification({ id: 22, readStatus: true })]), timestamp: '' });
    });

    store.loadNotifications({ page: 0, size: 20, type: null, unreadOnly: false });
    putSpy.mockReturnValueOnce(
      of({ success: true, message: 'OK', data: makeNotification({ id: 22, readStatus: true }), timestamp: '' }),
    );
    indicatorStore.markOneRead(22);

    // Server now reflects read #22 (0 unread) while delayed pre-mutation forkJoin still resolves with stale 5 / false
    holdPageRequest = false;
    freshUnreadCount = 0;
    pendingPage$.next({
      success: true,
      message: 'OK',
      data: makePage([makeNotification({ id: 22, readStatus: false })]),
      timestamp: '',
    });
    pendingPage$.complete();
    expect(indicatorStore.unreadCount()).toBe(0);
    expect(store.items()[0].readStatus).toBe(true);
  });

  it('refreshes unreadOnly view on markAsRead with out-of-range recovery and marks malformed counts unavailable', () => {
    const { store, indicatorStore, getSpy, putSpy } = setup();
    let call = 0;
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: -1 }, timestamp: '' });
      }
      call += 1;
      if (call === 1) {
        return of({
          success: true,
          message: 'OK',
          data: makePage([makeNotification({ id: 31, readStatus: false })], {
            number: 1,
            size: 10,
            totalElements: 11,
            totalPages: 2,
          }),
          timestamp: '',
        });
      }
      return of({
        success: true,
        message: 'OK',
        data: makePage([], { number: 1, size: 10, totalElements: 10, totalPages: 1 }),
        timestamp: '',
      });
    });

    store.loadNotifications({ page: 1, size: 10, type: null, unreadOnly: true });
    expect(indicatorStore.unreadCount()).toBeNull();
    expect(indicatorStore.unreadCountState()).toBe('unavailable');

    putSpy.mockReturnValueOnce(
      of({ success: true, message: 'OK', data: makeNotification({ id: 31, readStatus: true }), timestamp: '' }),
    );
    store.markAsRead(31);
    expect(store.recoveredQuery()).toEqual({ page: 0, size: 10, type: null, unreadOnly: true });
  });
});
