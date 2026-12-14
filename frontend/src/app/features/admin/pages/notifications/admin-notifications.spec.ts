import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PageResponse } from '../../../../core/api/page-response.model';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { NotificationApiService } from '../../../notifications/data/notification-api.service';
import { NotificationDto } from '../../../notifications/data/notification.model';
import { AdminNotificationsPage } from './admin-notifications';

function makePage(content: readonly NotificationDto[]): PageResponse<NotificationDto> {
  return {
    content,
    totalElements: content.length,
    totalPages: content.length > 0 ? 1 : 0,
    number: 0,
    size: 20,
    first: true,
    last: true,
    empty: content.length === 0,
  };
}

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: 77,
    customerId: 10,
    orderId: 901,
    type: 'INVENTORY_UNAVAILABLE',
    channel: 'EMAIL',
    title: 'Stock <script>alert(1)</script> Alert',
    message: 'Unable to reserve item <img src=x onerror=alert(2)> for order #901.',
    readStatus: false,
    deliveryStatus: 'FAILED',
    attemptCount: 1,
    simulated: true,
    failureReason: 'Simulated EMAIL failure',
    lastAttemptAt: '2026-12-15T01:15:00Z',
    deliveredAt: null,
    readAt: null,
    createdAt: '2026-12-15T01:14:00Z',
    attempts: [
      {
        id: 11,
        attemptNumber: 1,
        channel: 'EMAIL',
        status: 'FAILED',
        provider: 'SIMULATED_EMAIL',
        simulated: true,
        failureReason: 'Simulated EMAIL failure',
        attemptedAt: '2026-12-15T01:15:00Z',
      },
    ],
    ...overrides,
  };
}

describe('AdminNotificationsPage', () => {
  function setup(confirmResult = true) {
    const adminUser = signal<AuthUser | null>({
      userId: 1,
      email: 'ops@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });
    const confirmSpy = vi.fn(() => of(confirmResult));
    const getAdminNotifications = vi.fn().mockReturnValue(of(makePage([])));
    const getNotificationById = vi.fn();
    const retryAdminNotification = vi.fn();

    TestBed.configureTestingModule({
      imports: [AdminNotificationsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: AuthStore,
          useValue: {
            user: adminUser.asReadonly(),
            isAuthenticated: computed(() => adminUser() !== null),
            isAdmin: computed(() => adminUser()?.role === 'ADMIN'),
            sessionEpoch: signal(0).asReadonly(),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy, open: confirmSpy } },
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
      confirmSpy,
      getAdminNotifications,
      getNotificationById,
      retryAdminNotification,
    };
  }

  it('renders plain-text payloads without executing embedded HTML and executes confirmed retry', async () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
      matches: true,
      media: '(min-width: 1180px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }));
    const { confirmSpy, getAdminNotifications, getNotificationById, retryAdminNotification } = setup(true);
    try {
      const failed = makeNotification();
      const sent = makeNotification({
        deliveryStatus: 'SENT',
        attemptCount: 2,
        failureReason: null,
        deliveredAt: '2026-12-15T01:16:00Z',
      });

      getAdminNotifications.mockReturnValue(of(makePage([failed])));
      getNotificationById.mockReturnValue(of(failed));
      retryAdminNotification.mockReturnValue(of(sent));

      const fixture = TestBed.createComponent(AdminNotificationsPage);
      await fixture.whenStable();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('Notification Operations');
      expect(el.textContent).toContain('Stock <script>alert(1)</script> Alert');
      expect(el.querySelector('script')).toBeNull();
      expect(el.querySelector('img[onerror]')).toBeNull();

      const inspectBtn = Array.from(el.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Inspect'),
      ) as HTMLButtonElement;
      inspectBtn.click();
      await fixture.whenStable();

      expect(el.textContent).toContain('Unable to reserve item <img src=x onerror=alert(2)> for order #901.');

      getAdminNotifications.mockReturnValue(of(makePage([sent])));
      const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Retry Failed Delivery'),
      ) as HTMLButtonElement;
      retryBtn.click();
      await fixture.whenStable();

      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(retryAdminNotification).toHaveBeenCalledWith(77, 'SENT');
      expect(el.textContent).toContain('Delivered');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders empty and retryable service error states accurately', async () => {
    const { getAdminNotifications } = setup();
    getAdminNotifications.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            message: 'Notification service offline',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: null,
            isNetworkError: false,
          }),
      ),
    );

    const fixture = TestBed.createComponent(AdminNotificationsPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Notification Service Unavailable');

    getAdminNotifications.mockReturnValue(of(makePage([])));
    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry Loading Notifications'),
    ) as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();

    expect(el.textContent).toContain('No notifications recorded yet');
  });
});
