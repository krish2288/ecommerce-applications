import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { NotificationDto } from '../../data/notification.model';
import { NotificationsPage } from './notifications';

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: 301,
    customerId: 10,
    orderId: 88,
    type: 'PAYMENT_REFUNDED',
    channel: 'EMAIL',
    title: 'Simulated Refund Processed',
    message: 'A simulated refund of 48.00 USD <script>alert(1)</script> completed.',
    readStatus: false,
    deliveryStatus: 'SENT',
    attemptCount: 1,
    simulated: true,
    failureReason: null,
    lastAttemptAt: '2026-12-13T10:00:00Z',
    deliveredAt: '2026-12-13T10:00:00Z',
    readAt: null,
    createdAt: '2026-12-13T10:00:00Z',
    attempts: [],
    ...overrides,
  };
}

describe('NotificationsPage', () => {
  function setup(getOverride?: ReturnType<typeof vi.fn>, putOverride?: ReturnType<typeof vi.fn>) {
    const authUser: AuthUser = {
      userId: 10,
      email: 'alpha@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    };

    const getSpy =
      getOverride ??
      vi.fn().mockImplementation((endpoint: string) => {
        if (endpoint === '/notifications/unread-count') {
          return of({ success: true, message: 'OK', data: { count: 1 }, timestamp: '' });
        }
        return of({
          success: true,
          message: 'OK',
          data: {
            content: [
              makeNotification(),
              makeNotification({
                id: 302,
                orderId: 89,
                type: 'ORDER_DELIVERED',
                channel: 'IN_APP',
                title: 'Order Delivered',
                message: 'Your order ORD-089 has been delivered.',
                readStatus: true,
                simulated: false,
                readAt: '2026-12-12T15:00:00Z',
                createdAt: '2026-12-12T14:00:00Z',
              }),
            ],
            number: 0,
            size: 20,
            totalElements: 2,
            totalPages: 1,
            first: true,
            last: true,
            empty: false,
          },
          timestamp: '',
        });
      });

    const putSpy =
      putOverride ??
      vi.fn().mockImplementation((endpoint: string) => {
        if (endpoint.endsWith('/read-all')) {
          return of({ success: true, message: 'OK', data: { updated: 1 }, timestamp: '' });
        }
        return of({
          success: true,
          message: 'OK',
          data: makeNotification({ readStatus: true, readAt: '2026-12-13T10:15:00Z' }),
          timestamp: '',
        });
      });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([{ path: 'account/notifications', component: NotificationsPage }]),
        { provide: ApiClient, useValue: { get: getSpy, put: putSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: signal<AuthUser | null>(authUser).asReadonly(),
          },
        },
      ],
    });

    return { getSpy, putSpy };
  }

  it('renders read/unread states, simulated channel labels, safe contextual links, and marks items read cleanly', async () => {
    const { putSpy } = setup();
    const harness = await RouterTestingHarness.create('/account/notifications?page=0&size=20');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Notifications');
    expect(el.textContent).toContain('Simulated Email dispatch');
    expect(el.textContent).toContain('Unread');
    expect(el.textContent).toContain('Read');
    // Untrusted script text must be escaped as literal text, never executed as HTML element
    expect(el.querySelectorAll('script').length).toBe(0);
    expect(el.textContent).toContain('<script>alert(1)</script>');

    expect(el.querySelector('a[href="/account/orders/88"]')).toBeTruthy();
    expect(el.querySelector('a[href="/orders/88/confirmation"]')).toBeTruthy();

    const markOneBtn = el.querySelector('.nc-card__footer button') as HTMLButtonElement;
    expect(markOneBtn).toBeTruthy();
    markOneBtn.click();
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    expect(putSpy).toHaveBeenCalledWith('/notifications/301/read', {});
    expect(el.textContent).toContain('all read');
  });

  it('renders empty and unavailable states with working retry recovery', async () => {
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: 0 }, timestamp: '' });
      }
      return throwError(
        () =>
          new ApiError({
            kind: 'GATEWAY',
            status: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            message: 'Notification service unavailable',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/notifications',
            isNetworkError: false,
          }),
      );
    });

    setup(getSpy);
    const harness = await RouterTestingHarness.create('/account/notifications?page=0&size=20');
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Unable to load notifications');

    getSpy.mockImplementation((endpoint: string) =>
      endpoint === '/notifications/unread-count'
        ? of({ success: true, message: 'OK', data: { count: 0 }, timestamp: '' })
        : of({
            success: true,
            message: 'OK',
            data: {
              content: [],
              number: 0,
              size: 20,
              totalElements: 0,
              totalPages: 0,
              first: true,
              last: true,
              empty: true,
            },
            timestamp: '',
          }),
    );

    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry'),
    ) as HTMLButtonElement;
    retryBtn.click();
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    expect(el.textContent).toContain('No notifications yet');
  });

  it('distinguishes filtered counts from global unread totals, binds page size 20, and never claims all read when count is malformed', async () => {
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: 4 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          content: [makeNotification({ id: 302, type: 'ORDER_DELIVERED', readStatus: true })],
          number: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
          first: true,
          last: true,
          empty: false,
        },
        timestamp: '',
      });
    });

    setup(getSpy);
    const harness = await RouterTestingHarness.create(
      '/account/notifications?page=0&size=20&type=ORDER_DELIVERED',
    );
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    const el = harness.fixture.nativeElement as HTMLElement;
    const sizeSelect = el.querySelector('#notif-page-size') as HTMLSelectElement;
    expect(sizeSelect.value).toBe('20');
    expect(el.textContent).toContain('1 matching notification · 4 unread account-wide');

    // Malformed unread-count payload must never display "all read"
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/notifications/unread-count') {
        return of({ success: true, message: 'OK', data: { count: -5 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          content: [makeNotification({ id: 301, readStatus: false })],
          number: 0,
          size: 20,
          totalElements: 1,
          totalPages: 1,
          first: true,
          last: true,
          empty: false,
        },
        timestamp: '',
      });
    });
    const refreshBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Refresh'),
    ) as HTMLButtonElement;
    refreshBtn.click();
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();

    expect(el.textContent).toContain('account unread count unavailable');
    expect(el.textContent).not.toContain('all read');
  });
});
