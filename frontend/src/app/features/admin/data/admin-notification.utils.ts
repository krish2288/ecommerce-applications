import { Params } from '@angular/router';
import { PageResponse } from '../../../core/api/page-response.model';
import {
  NOTIFICATION_DELIVERY_STATUSES,
  NotificationDeliveryStatus,
  NotificationDto,
  NotificationType,
} from '../../notifications/data/notification.model';
import {
  hasUniqueNotifications,
  isKnownNotificationDeliveryStatus,
  isKnownNotificationType,
  isValidNotificationShape,
} from '../../notifications/data/notification.utils';
import {
  ADMIN_NOTIFICATION_PAGE_SIZE_OPTIONS,
  AdminNotificationDeliveryBadge,
  AdminNotificationQuery,
  AdminNotificationQueryParseResult,
  AdminNotificationRetryEligibility,
  DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE,
  MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS,
} from './admin-notification.model';

const ALLOWED_SIZES = new Set<number>(ADMIN_NOTIFICATION_PAGE_SIZE_OPTIONS);

export const ADMIN_NOTIFICATION_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  readonly value: NotificationDeliveryStatus | '';
  readonly label: string;
}> = [
  { value: '', label: 'All delivery statuses' },
  ...NOTIFICATION_DELIVERY_STATUSES.map((status) => ({
    value: status,
    label: describeNotificationDeliveryStatus(status).label,
  })),
];

export function createDefaultAdminNotificationQuery(): AdminNotificationQuery {
  return {
    page: 0,
    size: DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE,
    type: null,
    deliveryStatus: null,
  };
}

export function parseAdminNotificationQueryParams(
  raw: Params,
): AdminNotificationQueryParseResult {
  let hadInvalidParams = false;

  let page = 0;
  if (raw['page'] !== undefined) {
    const parsedPage = Number(raw['page']);
    if (Number.isSafeInteger(parsedPage) && parsedPage >= 0) {
      page = parsedPage;
    } else {
      hadInvalidParams = true;
    }
  }

  let size: number = DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE;
  if (raw['size'] !== undefined) {
    const parsedSize = Number(raw['size']);
    if (ALLOWED_SIZES.has(parsedSize)) {
      size = parsedSize;
    } else {
      hadInvalidParams = true;
    }
  }

  let type: NotificationType | null = null;
  if (raw['type'] !== undefined && String(raw['type']).trim().length > 0) {
    const normalizedType = String(raw['type']).trim().toUpperCase();
    if (isKnownNotificationType(normalizedType)) {
      type = normalizedType;
    } else {
      hadInvalidParams = true;
    }
  }

  let deliveryStatus: NotificationDeliveryStatus | null = null;
  if (raw['deliveryStatus'] !== undefined && String(raw['deliveryStatus']).trim().length > 0) {
    const normalizedStatus = String(raw['deliveryStatus']).trim().toUpperCase();
    if (isKnownNotificationDeliveryStatus(normalizedStatus)) {
      deliveryStatus = normalizedStatus;
    } else {
      hadInvalidParams = true;
    }
  }

  return {
    query: { page, size, type, deliveryStatus },
    hadInvalidParams,
  };
}

export function serializeAdminNotificationQueryParams(
  query: AdminNotificationQuery,
): Params {
  const params: Params = {};
  if (query.page > 0) {
    params['page'] = String(query.page);
  }
  if (query.size !== DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE) {
    params['size'] = String(query.size);
  }
  if (query.type !== null) {
    params['type'] = query.type;
  }
  if (query.deliveryStatus !== null) {
    params['deliveryStatus'] = query.deliveryStatus;
  }
  return params;
}

export function isValidAdminNotification(raw: unknown): raw is NotificationDto {
  return isValidNotificationShape(raw);
}

export function validateAdminNotificationPage(
  raw: unknown,
): PageResponse<NotificationDto> | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const page = raw as Partial<PageResponse<NotificationDto>>;
  if (
    !Array.isArray(page.content) ||
    typeof page.totalElements !== 'number' ||
    !Number.isSafeInteger(page.totalElements) ||
    page.totalElements < 0 ||
    typeof page.totalPages !== 'number' ||
    !Number.isSafeInteger(page.totalPages) ||
    page.totalPages < 0 ||
    typeof page.number !== 'number' ||
    !Number.isSafeInteger(page.number) ||
    page.number < 0 ||
    typeof page.size !== 'number' ||
    !Number.isSafeInteger(page.size) ||
    page.size < 1
  ) {
    return null;
  }

  for (const item of page.content) {
    if (!isValidAdminNotification(item)) {
      return null;
    }
  }
  if (!hasUniqueNotifications(page.content)) {
    return null;
  }

  return page as PageResponse<NotificationDto>;
}

export function describeNotificationDeliveryStatus(
  status: NotificationDeliveryStatus,
): AdminNotificationDeliveryBadge {
  switch (status) {
    case 'SENT':
      return { label: 'Delivered', variant: 'success' };
    case 'FAILED':
      return { label: 'Delivery Failed', variant: 'error' };
    case 'PROCESSING':
      return { label: 'Delivering', variant: 'info' };
    case 'PENDING':
      return { label: 'Queued', variant: 'warning' };
  }
}

export function evaluateAdminNotificationRetryEligibility(
  notification: NotificationDto,
): AdminNotificationRetryEligibility {
  const attemptsRemaining = Math.max(
    0,
    MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS - notification.attemptCount,
  );

  if (notification.deliveryStatus === 'SENT') {
    return {
      eligible: false,
      code: 'ALREADY_SENT',
      reason: 'Notification has already been delivered.',
      attemptsRemaining,
    };
  }
  if (notification.deliveryStatus === 'PROCESSING') {
    return {
      eligible: false,
      code: 'PROCESSING',
      reason: 'Delivery attempt is currently in progress.',
      attemptsRemaining,
    };
  }
  if (notification.deliveryStatus !== 'FAILED') {
    return {
      eligible: false,
      code: 'PENDING',
      reason: 'Only failed notifications can be manually retried.',
      attemptsRemaining,
    };
  }
  if (notification.attemptCount >= MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS) {
    return {
      eligible: false,
      code: 'RETRY_LIMIT_EXCEEDED',
      reason: `Maximum delivery retry attempts (${MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS}/${MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS}) reached.`,
      attemptsRemaining: 0,
    };
  }
  return {
    eligible: true,
    code: 'ELIGIBLE',
    reason: `${attemptsRemaining} retry attempt${attemptsRemaining === 1 ? '' : 's'} remaining (max ${MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS}).`,
    attemptsRemaining,
  };
}
