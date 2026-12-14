import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationApiService } from '../../notifications/data/notification-api.service';
import { NotificationDto } from '../../notifications/data/notification.model';
import { AdminNotificationStore } from './admin-notification.store';
import { createDefaultAdminNotificationQuery } from './admin-notification.utils';

function makePage(
  content: readonly NotificationDto[],
  totalElements: number,
  totalPages: number,
  number: number,
  size: number,
): PageResponse<NotificationDto> {
  return {
    content,
    totalElements,
    totalPages,
    number,
    size,
    first: number === 0,
    last: number >= Math.max(0, totalPages - 1),
    empty: content.length === 0,
  };
}

function makeGatewayError(): ApiError {
  return new ApiError({
    kind: 'GATEWAY',
    status: 503,
    errorCode: 'GATEWAY_TIMEOUT',
    message: 'Gateway timeout',
    fieldErrors: null,
    requestId: null,
    timestamp: null,
    path: null,
    isNetworkError: false,
  });
}

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: 41,
    customerId: 10,
    orderId: 300,
    type: 'PAYMENT_FAILED',
    channel: 'EMAIL',
    title: 'Simulated Payment Failed',
    message: 'Simulated payment could not complete.',
    readStatus: false,
    deliveryStatus: 'FAILED',
    attemptCount: 1,
    simulated: true,
    failureReason: 'Simulated external delivery failure for channel EMAIL',
    lastAttemptAt: '2026-12-15T01:10:00Z',
    deliveredAt: null,
    readAt: null,
    createdAt: '2026-12-15T01:09:59Z',
    attempts: [],
    ...overrides,
  };
}

describe('AdminNotificationStore', () => {
  function setup(initialUser: AuthUser | null = {
    userId: 1,
    email: 'admin@brevik.test',
    firstName: 'Ops',
    lastName: 'Admin',
    role: 'ADMIN',
  }) {
    const userSignal = signal<AuthUser | null>(initialUser);
    const epochSignal = signal(0);
    const getAdminNotifications = vi.fn();
    const getNotificationById = vi.fn();
    const retryAdminNotification = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminNotificationStore,
        {
          provide: AuthStore,
          useValue: {
            user: userSignal.asReadonly(),
            isAuthenticated: computed(() => userSignal() !== null),
            isAdmin: computed(() => userSignal()?.role === 'ADMIN'),
            sessionEpoch: epochSignal.asReadonly(),
          },
        },
        {
          provide: NotificationApiService,
          useValue: {
            getAdminNotifications,
            getNotificationById,
            retryAdminNotification,
          },
        },
      ],
    });

    return {
      store: TestBed.inject(AdminNotificationStore),
      userSignal,
      epochSignal,
      getAdminNotifications,
      getNotificationById,
      retryAdminNotification,
    };
  }

  it('loads paginated notifications, reuses unfiltered totals, and recovers out-of-range pages', () => {
    const { store, getAdminNotifications } = setup();
    const row = makeNotification();

    getAdminNotifications.mockImplementation((q: { deliveryStatus?: string | null }) => {
      if (q.deliveryStatus === 'FAILED') {
        return of(makePage([row], 4, 4, 0, 1));
      }
      return of(makePage([row], 18, 1, 0, 20));
    });

    store.loadNotifications(createDefaultAdminNotificationQuery());

    expect(store.listStatus()).toBe('loaded');
    expect(store.notifications()).toEqual([row]);
    expect(store.summaryCounts()).toEqual({
      totalNotifications: 18,
      failedDeliveries: 4,
      status: 'loaded',
      error: null,
    });
    // Unfiltered load makes 1 main call + 1 FAILED summary call (zero duplicate total call)
    expect(getAdminNotifications).toHaveBeenCalledTimes(2);

    getAdminNotifications.mockReturnValueOnce(of(makePage([], 18, 1, 5, 20)));
    store.loadNotifications({ page: 5, size: 20, type: null, deliveryStatus: null });
    expect(store.outOfRangeTargetPage()).toBe(0);
  });

  it('prevents concurrent retry clicks, updates authoritative state, and handles ambiguous errors without auto-replay', () => {
    const { store, getAdminNotifications, getNotificationById, retryAdminNotification } = setup();
    const failed = makeNotification({ id: 41, deliveryStatus: 'FAILED', attemptCount: 1 });
    const delivered = makeNotification({
      id: 41,
      deliveryStatus: 'SENT',
      attemptCount: 2,
      failureReason: null,
      deliveredAt: '2026-12-15T01:12:00Z',
    });

    getAdminNotifications.mockReturnValue(of(makePage([failed], 1, 1, 0, 20)));
    getNotificationById.mockReturnValue(of(failed));
    store.loadNotifications({ page: 0, size: 20, type: null, deliveryStatus: 'FAILED' });
    store.inspectNotification(41);

    const retrySubject = new Subject<NotificationDto | null>();
    retryAdminNotification.mockReturnValueOnce(retrySubject.asObservable());

    store.retryDelivery(41, 'SENT');
    expect(store.retryingIds().has(41)).toBe(true);
    // Duplicate submission while in flight is ignored
    store.retryDelivery(41, 'SENT');
    expect(retryAdminNotification).toHaveBeenCalledTimes(1);

    // After retry succeeds, summary counts refresh to 1 total and 0 remaining failed
    getAdminNotifications.mockImplementation((q: { deliveryStatus?: string | null }) =>
      q.deliveryStatus === 'FAILED'
        ? of(makePage([], 0, 0, 0, 20))
        : of(makePage([delivered], 1, 1, 0, 20)),
    );
    retrySubject.next(delivered);
    retrySubject.complete();

    expect(store.retryingIds().has(41)).toBe(false);
    expect(store.detailNotification()?.deliveryStatus).toBe('SENT');
    expect(store.retryFeedback()?.kind).toBe('success');
    expect(store.summaryCounts().failedDeliveries).toBe(0);

    // Ambiguous 503 preserves no auto-replay and prompts reconciliation
    const stillFailed = makeNotification({ id: 52, deliveryStatus: 'FAILED', attemptCount: 2 });
    getAdminNotifications.mockReturnValue(of(makePage([stillFailed], 1, 1, 0, 20)));
    getNotificationById.mockReturnValue(of(stillFailed));
    store.loadNotifications({ page: 0, size: 20, type: null, deliveryStatus: 'FAILED' });
    store.inspectNotification(52);

    retryAdminNotification.mockReturnValueOnce(throwError(() => makeGatewayError()));
    store.retryDelivery(52, 'SENT');
    expect(retryAdminNotification).toHaveBeenCalledTimes(2);
    expect(store.retryFeedback()?.kind).toBe('ambiguous');
  });

  it('clears all admin state immediately on session switch or authorization failure and drops stale responses', () => {
    const { store, userSignal, epochSignal, getAdminNotifications } = setup();
    const pendingList = new Subject<PageResponse<NotificationDto> | null>();
    getAdminNotifications.mockReturnValue(pendingList.asObservable());

    store.loadNotifications(createDefaultAdminNotificationQuery());
    expect(store.listStatus()).toBe('loading');

    // Flush effect baseline before changing epoch, then flush session epoch bump
    TestBed.flushEffects();
    epochSignal.set(1);
    TestBed.flushEffects();
    pendingList.next(makePage([makeNotification()], 1, 1, 0, 20));
    pendingList.complete();
    expect(store.notifications()).toEqual([]);

    // Non-admin user cannot invoke admin endpoints
    userSignal.set({
      userId: 10,
      email: 'cust@brevik.test',
      firstName: 'C',
      lastName: 'U',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();
    store.loadNotifications(createDefaultAdminNotificationQuery());
    expect(store.listStatus()).toBe('unauthorized');
    expect(getAdminNotifications).toHaveBeenCalledTimes(2); // initial 2 calls only; 0 after downgrade
  });
});
