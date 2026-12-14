import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_DELIVERY_STATUSES,
  NOTIFICATION_TYPES,
  NotificationActionLink,
  NotificationCategoryMeta,
  NotificationChannel,
  NotificationChannelMeta,
  NotificationDeliveryAttemptDto,
  NotificationDeliveryStatus,
  NotificationDto,
  NotificationType,
  NotificationTypeFilterOption,
} from './notification.model';

const TYPE_SET: ReadonlySet<string> = new Set(NOTIFICATION_TYPES);
const CHANNEL_SET: ReadonlySet<string> = new Set(NOTIFICATION_CHANNELS);
const DELIVERY_STATUS_SET: ReadonlySet<string> = new Set(NOTIFICATION_DELIVERY_STATUSES);

const CATEGORY_MAP: Readonly<Record<NotificationType, NotificationCategoryMeta>> = {
  ORDER_CREATED: {
    groupLabel: 'Orders',
    typeLabel: 'Order Placed',
    icon: 'cart',
    badgeVariant: 'info',
  },
  ORDER_CONFIRMED: {
    groupLabel: 'Orders',
    typeLabel: 'Order Confirmed',
    icon: 'check-circle',
    badgeVariant: 'success',
  },
  ORDER_PROCESSING: {
    groupLabel: 'Orders',
    typeLabel: 'Order Preparing',
    icon: 'info',
    badgeVariant: 'info',
  },
  ORDER_SHIPPED: {
    groupLabel: 'Delivery',
    typeLabel: 'Order Shipped',
    icon: 'cart',
    badgeVariant: 'info',
  },
  ORDER_OUT_FOR_DELIVERY: {
    groupLabel: 'Delivery',
    typeLabel: 'Out for Delivery',
    icon: 'cart',
    badgeVariant: 'info',
  },
  ORDER_DELIVERED: {
    groupLabel: 'Delivery',
    typeLabel: 'Order Delivered',
    icon: 'check-circle',
    badgeVariant: 'success',
  },
  ORDER_CANCELLED: {
    groupLabel: 'Orders',
    typeLabel: 'Order Cancelled',
    icon: 'alert',
    badgeVariant: 'neutral',
  },
  ORDER_FAILED: {
    groupLabel: 'Orders',
    typeLabel: 'Order Failed',
    icon: 'alert',
    badgeVariant: 'error',
  },
  PAYMENT_SUCCESS: {
    groupLabel: 'Payments',
    typeLabel: 'Payment Settled',
    icon: 'credit-card',
    badgeVariant: 'success',
  },
  PAYMENT_FAILED: {
    groupLabel: 'Payments',
    typeLabel: 'Payment Failed',
    icon: 'credit-card',
    badgeVariant: 'error',
  },
  PAYMENT_REFUNDED: {
    groupLabel: 'Payments',
    typeLabel: 'Payment Refunded',
    icon: 'credit-card',
    badgeVariant: 'info',
  },
  INVENTORY_UNAVAILABLE: {
    groupLabel: 'Inventory',
    typeLabel: 'Stock Unavailable',
    icon: 'alert',
    badgeVariant: 'warning',
  },
};

export const NOTIFICATION_TYPE_FILTER_OPTIONS: readonly NotificationTypeFilterOption[] = [
  { value: '', label: 'All notification types' },
  { value: 'ORDER_CREATED', label: 'Order Placed' },
  { value: 'ORDER_CONFIRMED', label: 'Order Confirmed' },
  { value: 'ORDER_PROCESSING', label: 'Order Preparing' },
  { value: 'ORDER_SHIPPED', label: 'Order Shipped' },
  { value: 'ORDER_OUT_FOR_DELIVERY', label: 'Out for Delivery' },
  { value: 'ORDER_DELIVERED', label: 'Order Delivered' },
  { value: 'ORDER_CANCELLED', label: 'Order Cancelled' },
  { value: 'ORDER_FAILED', label: 'Order Failed' },
  { value: 'PAYMENT_SUCCESS', label: 'Payment Settled' },
  { value: 'PAYMENT_FAILED', label: 'Payment Failed' },
  { value: 'PAYMENT_REFUNDED', label: 'Payment Refunded' },
  { value: 'INVENTORY_UNAVAILABLE', label: 'Stock Unavailable' },
];

export function parseStrictPositiveNotificationId(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

export function parseStrictUnreadCount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = (raw as { count?: unknown }).count;
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0
    ? candidate
    : null;
}

export function isKnownNotificationType(raw: unknown): raw is NotificationType {
  return typeof raw === 'string' && TYPE_SET.has(raw);
}

export function isKnownNotificationChannel(raw: unknown): raw is NotificationChannel {
  return typeof raw === 'string' && CHANNEL_SET.has(raw);
}

export function isKnownNotificationDeliveryStatus(raw: unknown): raw is NotificationDeliveryStatus {
  return typeof raw === 'string' && DELIVERY_STATUS_SET.has(raw);
}

function isValidDeliveryAttempt(raw: unknown): raw is NotificationDeliveryAttemptDto {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const a = raw as Partial<NotificationDeliveryAttemptDto>;
  return (
    typeof a.id === 'number' &&
    Number.isSafeInteger(a.id) &&
    a.id >= 1 &&
    typeof a.attemptNumber === 'number' &&
    Number.isSafeInteger(a.attemptNumber) &&
    a.attemptNumber >= 1 &&
    isKnownNotificationChannel(a.channel) &&
    (a.status === 'SENT' || a.status === 'FAILED') &&
    typeof a.simulated === 'boolean' &&
    typeof a.attemptedAt === 'string' &&
    a.attemptedAt.trim().length > 0
  );
}

export function isValidNotificationShape(raw: unknown): raw is NotificationDto {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const n = raw as Partial<NotificationDto>;
  if (
    parseStrictPositiveNotificationId(n.id) === null ||
    parseStrictPositiveNotificationId(n.customerId) === null ||
    !isKnownNotificationType(n.type) ||
    !isKnownNotificationChannel(n.channel) ||
    !isKnownNotificationDeliveryStatus(n.deliveryStatus) ||
    typeof n.readStatus !== 'boolean' ||
    typeof n.simulated !== 'boolean' ||
    typeof n.attemptCount !== 'number' ||
    !Number.isSafeInteger(n.attemptCount) ||
    n.attemptCount < 0 ||
    typeof n.title !== 'string' ||
    n.title.trim().length === 0 ||
    typeof n.message !== 'string' ||
    n.message.trim().length === 0 ||
    typeof n.createdAt !== 'string' ||
    n.createdAt.trim().length === 0
  ) {
    return false;
  }

  if (n.orderId !== null && n.orderId !== undefined) {
    if (parseStrictPositiveNotificationId(n.orderId) === null) {
      return false;
    }
  }

  if (n.attempts !== null && n.attempts !== undefined) {
    if (!Array.isArray(n.attempts)) {
      return false;
    }
    const seenAttemptIds = new Set<number>();
    for (const attempt of n.attempts) {
      if (!isValidDeliveryAttempt(attempt) || seenAttemptIds.has(attempt.id)) {
        return false;
      }
      seenAttemptIds.add(attempt.id);
    }
  }

  return true;
}

/**
 * Enforces notification ownership (`customerId === expectedCustomerId`), supported enums,
 * valid positive IDs, plain-text string fields, and optional delivery-attempt integrity.
 */
export function isValidCustomerNotification(
  raw: unknown,
  expectedCustomerId: number,
): raw is NotificationDto {
  return (
    Number.isSafeInteger(expectedCustomerId) &&
    expectedCustomerId >= 1 &&
    isValidNotificationShape(raw) &&
    raw.customerId === expectedCustomerId
  );
}

export function hasUniqueNotifications(items: readonly NotificationDto[]): boolean {
  const seen = new Set<number>();
  for (const item of items) {
    if (seen.has(item.id)) {
      return false;
    }
    seen.add(item.id);
  }
  return true;
}

export function describeNotificationCategory(type: NotificationType): NotificationCategoryMeta {
  return CATEGORY_MAP[type];
}

export function describeNotificationChannel(notification: NotificationDto): NotificationChannelMeta {
  const isSimulatedExternal =
    notification.simulated ||
    notification.channel === 'EMAIL' ||
    notification.channel === 'SMS';

  let channelLabel = 'In-app inbox alert';
  if (notification.channel === 'EMAIL') {
    channelLabel = notification.simulated ? 'Simulated Email dispatch' : 'Email dispatch';
  } else if (notification.channel === 'SMS') {
    channelLabel = notification.simulated ? 'Simulated SMS dispatch' : 'SMS dispatch';
  }

  let deliveryNote: string | null = null;
  if (notification.deliveryStatus === 'FAILED') {
    deliveryNote = notification.failureReason
      ? `External delivery failed: ${notification.failureReason}`
      : 'External simulated channel dispatch did not complete.';
  } else if (
    notification.deliveryStatus === 'PENDING' ||
    notification.deliveryStatus === 'PROCESSING'
  ) {
    deliveryNote = 'External channel dispatch is still processing.';
  }

  return {
    channelLabel,
    deliveryNote,
    isSimulatedExternal,
  };
}

/**
 * Builds strict allowlisted internal routes purely from verified entity IDs and enum types.
 * Never executes arbitrary URLs or infers payment IDs absent from `NotificationDTO`.
 */
export function resolveNotificationActions(
  notification: NotificationDto,
): readonly NotificationActionLink[] {
  const orderId = parseStrictPositiveNotificationId(notification.orderId);
  if (orderId === null) {
    return [];
  }

  const links: NotificationActionLink[] = [
    {
      label: `View Order #${orderId}`,
      commands: ['/account/orders', orderId],
    },
  ];

  if (
    notification.type === 'PAYMENT_SUCCESS' ||
    notification.type === 'PAYMENT_REFUNDED' ||
    notification.type === 'ORDER_CONFIRMED'
  ) {
    links.push({
      label: 'Order Confirmation',
      commands: ['/orders', orderId, 'confirmation'],
    });
  }

  return links;
}
