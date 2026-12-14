import { describe, expect, it } from 'vitest';
import { NotificationDto } from '../../notifications/data/notification.model';
import {
  describeNotificationDeliveryStatus,
  evaluateAdminNotificationRetryEligibility,
  isValidAdminNotification,
  parseAdminNotificationQueryParams,
  serializeAdminNotificationQueryParams,
  validateAdminNotificationPage,
} from './admin-notification.utils';

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: 101,
    customerId: 12,
    orderId: 500,
    type: 'PAYMENT_SUCCESS',
    channel: 'EMAIL',
    title: 'Simulated Payment Successful',
    message: 'Payment settled.',
    readStatus: false,
    deliveryStatus: 'SENT',
    attemptCount: 1,
    simulated: true,
    failureReason: null,
    lastAttemptAt: '2026-12-15T01:00:00Z',
    deliveredAt: '2026-12-15T01:00:00Z',
    readAt: null,
    createdAt: '2026-12-15T00:59:59Z',
    attempts: [],
    ...overrides,
  };
}

describe('admin-notification.utils', () => {
  it('parses and normalizes URL query parameters cleanly', () => {
    const valid = parseAdminNotificationQueryParams({
      page: '2',
      size: '50',
      type: 'payment_failed',
      deliveryStatus: 'failed',
    });
    expect(valid.hadInvalidParams).toBe(false);
    expect(valid.query).toEqual({
      page: 2,
      size: 50,
      type: 'PAYMENT_FAILED',
      deliveryStatus: 'FAILED',
    });

    const invalid = parseAdminNotificationQueryParams({
      page: '-3',
      size: '999',
      type: 'UNKNOWN_EVENT',
      deliveryStatus: 'BOGUS',
    });
    expect(invalid.hadInvalidParams).toBe(true);
    expect(invalid.query).toEqual({
      page: 0,
      size: 20,
      type: null,
      deliveryStatus: null,
    });

    expect(serializeAdminNotificationQueryParams(valid.query)).toEqual({
      page: '2',
      size: '50',
      type: 'PAYMENT_FAILED',
      deliveryStatus: 'FAILED',
    });
    expect(serializeAdminNotificationQueryParams(invalid.query)).toEqual({});
  });

  it('evaluates retry eligibility strictly from delivery status and max 3 attempts', () => {
    expect(
      evaluateAdminNotificationRetryEligibility(
        makeNotification({ deliveryStatus: 'FAILED', attemptCount: 1, readStatus: true }),
      ),
    ).toEqual({
      eligible: true,
      code: 'ELIGIBLE',
      reason: '2 retry attempts remaining (max 3).',
      attemptsRemaining: 2,
    });

    expect(
      evaluateAdminNotificationRetryEligibility(
        makeNotification({ deliveryStatus: 'FAILED', attemptCount: 3 }),
      ).code,
    ).toBe('RETRY_LIMIT_EXCEEDED');

    expect(
      evaluateAdminNotificationRetryEligibility(
        makeNotification({ deliveryStatus: 'SENT', attemptCount: 1 }),
      ).code,
    ).toBe('ALREADY_SENT');

    expect(
      evaluateAdminNotificationRetryEligibility(
        makeNotification({ deliveryStatus: 'PROCESSING', attemptCount: 1 }),
      ).code,
    ).toBe('PROCESSING');

    expect(
      evaluateAdminNotificationRetryEligibility(
        makeNotification({ deliveryStatus: 'PENDING', attemptCount: 0 }),
      ).code,
    ).toBe('PENDING');
  });

  it('validates notification records, pages, and delivery status labels', () => {
    const valid = makeNotification();
    expect(isValidAdminNotification(valid)).toBe(true);
    expect(isValidAdminNotification(makeNotification({ customerId: 0 }))).toBe(false);
    expect(
      isValidAdminNotification(
        makeNotification({
          attempts: [
            {
              id: 1,
              attemptNumber: 1,
              channel: 'EMAIL',
              status: 'FAILED',
              provider: 'SIMULATED_EMAIL',
              simulated: true,
              failureReason: 'Simulated error',
              attemptedAt: '2026-12-15T01:00:00Z',
            },
            {
              id: 1,
              attemptNumber: 2,
              channel: 'EMAIL',
              status: 'SENT',
              provider: 'SIMULATED_EMAIL',
              simulated: true,
              failureReason: null,
              attemptedAt: '2026-12-15T01:01:00Z',
            },
          ],
        }),
      ),
    ).toBe(false);

    const validatedPage = validateAdminNotificationPage({
      content: [valid],
      totalElements: 1,
      totalPages: 1,
      number: 0,
      size: 20,
    });
    expect(validatedPage?.content).toHaveLength(1);
    expect(
      validateAdminNotificationPage({
        content: [valid, valid],
        totalElements: 2,
        totalPages: 1,
        number: 0,
        size: 20,
      }),
    ).toBeNull();

    expect(describeNotificationDeliveryStatus('FAILED').variant).toBe('error');
    expect(describeNotificationDeliveryStatus('SENT').variant).toBe('success');
  });
});
