import {
  NotificationDeliveryStatus,
  NotificationType,
} from '../../notifications/data/notification.model';
import { BadgeVariant } from '../../../shared/ui/badge/badge';

export const DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE = 20;
export const ADMIN_NOTIFICATION_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
export const MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS = 3;

export type AdminNotificationSimulatedOutcome = 'SENT' | 'FAILED';

export interface AdminNotificationQuery {
  readonly page: number;
  readonly size: number;
  readonly type: NotificationType | null;
  readonly deliveryStatus: NotificationDeliveryStatus | null;
}

export interface AdminNotificationQueryParseResult {
  readonly query: AdminNotificationQuery;
  readonly hadInvalidParams: boolean;
}

export interface AdminNotificationDeliveryBadge {
  readonly label: string;
  readonly variant: BadgeVariant;
}

export type AdminNotificationRetryEligibilityCode =
  | 'ELIGIBLE'
  | 'ALREADY_SENT'
  | 'PROCESSING'
  | 'PENDING'
  | 'RETRY_LIMIT_EXCEEDED';

export interface AdminNotificationRetryEligibility {
  readonly eligible: boolean;
  readonly code: AdminNotificationRetryEligibilityCode;
  readonly reason: string;
  readonly attemptsRemaining: number;
}

export type AdminNotificationSummaryStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'stale'
  | 'unavailable';

export interface AdminNotificationSummaryCounts {
  readonly totalNotifications: number | null;
  readonly failedDeliveries: number | null;
  readonly status: AdminNotificationSummaryStatus;
  readonly error: string | null;
}
