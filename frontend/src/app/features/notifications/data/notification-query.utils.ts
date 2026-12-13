import { Params } from '@angular/router';
import { NotificationPageQuery, NotificationType } from './notification.model';
import { isKnownNotificationType } from './notification.utils';

export const NOTIFICATION_PAGE_SIZES = [10, 20, 50] as const;
export const DEFAULT_NOTIFICATION_PAGE_SIZE = 20;

export function parseNotificationPageQuery(params: Params): NotificationPageQuery {
  const rawPage = readScalarParam(params['page']);
  const rawSize = readScalarParam(params['size']);
  const rawType = readScalarParam(params['type']);
  const rawUnreadOnly = readScalarParam(params['unreadOnly']);

  const parsedPage = parseNonNegativeInt(rawPage);
  const parsedSize = parsePositiveInt(rawSize);

  const normalizedTypeRaw = rawType ? rawType.trim().toUpperCase() : '';
  const type: NotificationType | null = isKnownNotificationType(normalizedTypeRaw)
    ? normalizedTypeRaw
    : null;

  const unreadOnly = rawUnreadOnly?.trim().toLowerCase() === 'true';

  return {
    page: parsedPage ?? 0,
    size: NOTIFICATION_PAGE_SIZES.includes(
      parsedSize as (typeof NOTIFICATION_PAGE_SIZES)[number],
    )
      ? (parsedSize as number)
      : DEFAULT_NOTIFICATION_PAGE_SIZE,
    type,
    unreadOnly,
  };
}

export function buildNotificationQueryParams(
  query: NotificationPageQuery,
): Record<string, string | number> {
  const normalized = parseNotificationPageQuery({
    page: String(query.page),
    size: String(query.size),
    type: query.type ?? undefined,
    unreadOnly: query.unreadOnly ? 'true' : undefined,
  });

  const result: Record<string, string | number> = {
    page: normalized.page,
    size: normalized.size,
  };
  if (normalized.type !== null) {
    result['type'] = normalized.type;
  }
  if (normalized.unreadOnly) {
    result['unreadOnly'] = 'true';
  }
  return result;
}

export function notificationQueriesEqual(
  a: NotificationPageQuery,
  b: NotificationPageQuery,
): boolean {
  return (
    a.page === b.page &&
    a.size === b.size &&
    a.type === b.type &&
    a.unreadOnly === b.unreadOnly
  );
}

function readScalarParam(val: unknown): string | undefined {
  if (typeof val === 'string') {
    return val;
  }
  if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'string') {
    return val[0];
  }
  return undefined;
}

function parseNonNegativeInt(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw.trim())) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}
