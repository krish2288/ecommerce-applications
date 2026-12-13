import { NotificationDto } from './notification.model';
import {
  describeNotificationCategory,
  describeNotificationChannel,
  hasUniqueNotifications,
  isValidCustomerNotification,
  parseStrictUnreadCount,
  resolveNotificationActions,
} from './notification.utils';

function makeNotification(overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: 11,
    customerId: 10,
    orderId: 55,
    type: 'PAYMENT_REFUNDED',
    channel: 'EMAIL',
    title: 'Simulated Refund Processed',
    message: 'A simulated refund of 48.00 USD has been processed for order #55.',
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

describe('notification.utils', () => {
  it('enforces ownership, positive safe IDs, known enums, and attempt integrity', () => {
    const valid = makeNotification();
    expect(isValidCustomerNotification(valid, 10)).toBe(true);
    expect(isValidCustomerNotification(valid, 99)).toBe(false);
    expect(isValidCustomerNotification(makeNotification({ id: 0 }), 10)).toBe(false);
    expect(
      isValidCustomerNotification(makeNotification({ type: 'UNKNOWN_EVENT' as never }), 10),
    ).toBe(false);
    expect(
      isValidCustomerNotification(makeNotification({ orderId: -5 }), 10),
    ).toBe(false);
    expect(
      hasUniqueNotifications([makeNotification({ id: 1 }), makeNotification({ id: 1 })]),
    ).toBe(false);

    expect(parseStrictUnreadCount({ count: 0 })).toBe(0);
    expect(parseStrictUnreadCount({ count: 7 })).toBe(7);
    expect(parseStrictUnreadCount(null)).toBeNull();
    expect(parseStrictUnreadCount({})).toBeNull();
    expect(parseStrictUnreadCount({ count: -1 })).toBeNull();
    expect(parseStrictUnreadCount({ count: 1.5 })).toBeNull();
    expect(parseStrictUnreadCount({ count: '3' })).toBeNull();
    expect(parseStrictUnreadCount({ count: Number.NaN })).toBeNull();
  });

  it('provides honest simulated channel metadata and allowlisted order/confirmation routes without inventing payment IDs', () => {
    const refunded = makeNotification();
    expect(describeNotificationCategory(refunded.type)).toEqual(
      expect.objectContaining({ groupLabel: 'Payments', typeLabel: 'Payment Refunded' }),
    );
    expect(describeNotificationChannel(refunded)).toEqual({
      channelLabel: 'Simulated Email dispatch',
      deliveryNote: null,
      isSimulatedExternal: true,
    });
    expect(resolveNotificationActions(refunded)).toEqual([
      { label: 'View Order #55', commands: ['/account/orders', 55] },
      { label: 'Order Confirmation', commands: ['/orders', 55, 'confirmation'] },
    ]);

    const deliveryAlert = makeNotification({
      type: 'ORDER_SHIPPED',
      channel: 'SMS',
      deliveryStatus: 'FAILED',
      failureReason: 'Simulated SMS carrier error',
      orderId: 55,
    });
    expect(describeNotificationChannel(deliveryAlert)).toEqual({
      channelLabel: 'Simulated SMS dispatch',
      deliveryNote: 'External delivery failed: Simulated SMS carrier error',
      isSimulatedExternal: true,
    });
    expect(resolveNotificationActions(deliveryAlert)).toEqual([
      { label: 'View Order #55', commands: ['/account/orders', 55] },
    ]);
    expect(resolveNotificationActions(makeNotification({ orderId: null }))).toEqual([]);
  });
});
