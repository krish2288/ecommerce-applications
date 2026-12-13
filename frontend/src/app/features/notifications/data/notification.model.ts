import { IconName } from '../../../shared/ui/icon/icon';
import { BadgeVariant } from '../../../shared/ui/badge/badge';

export const NOTIFICATION_TYPES = [
  'ORDER_CREATED',
  'ORDER_CONFIRMED',
  'ORDER_PROCESSING',
  'ORDER_SHIPPED',
  'ORDER_OUT_FOR_DELIVERY',
  'ORDER_DELIVERED',
  'ORDER_CANCELLED',
  'ORDER_FAILED',
  'PAYMENT_SUCCESS',
  'PAYMENT_FAILED',
  'PAYMENT_REFUNDED',
  'INVENTORY_UNAVAILABLE',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['IN_APP', 'EMAIL', 'SMS'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_DELIVERY_STATUSES = [
  'PENDING',
  'PROCESSING',
  'SENT',
  'FAILED',
] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

export interface NotificationDeliveryAttemptDto {
  readonly id: number;
  readonly attemptNumber: number;
  readonly channel: NotificationChannel | string;
  readonly status: 'SENT' | 'FAILED' | string;
  readonly provider: string | null;
  readonly simulated: boolean;
  readonly failureReason: string | null;
  readonly attemptedAt: string;
}

export interface NotificationDto {
  readonly id: number;
  readonly customerId: number;
  readonly orderId: number | null;
  readonly type: NotificationType;
  readonly channel: NotificationChannel;
  readonly title: string;
  readonly message: string;
  readonly readStatus: boolean;
  readonly deliveryStatus: NotificationDeliveryStatus;
  readonly attemptCount: number;
  readonly simulated: boolean;
  readonly failureReason: string | null;
  readonly lastAttemptAt: string | null;
  readonly deliveredAt: string | null;
  readonly readAt: string | null;
  readonly createdAt: string;
  readonly attempts?: readonly NotificationDeliveryAttemptDto[] | null;
}

export interface NotificationUnreadCountDto {
  readonly count: number;
}

export interface NotificationMarkAllReadDto {
  readonly updated: number;
}

export interface NotificationPageQuery {
  readonly page: number;
  readonly size: number;
  readonly type: NotificationType | null;
  readonly unreadOnly: boolean;
}

export type NotificationIndicatorStatus = 'idle' | 'loading' | 'loaded' | 'error';
export type NotificationUnreadCountState =
  | 'idle'
  | 'loading'
  | 'authoritative'
  | 'stale'
  | 'unavailable';
export type NotificationDropdownStatus = 'idle' | 'loading' | 'loaded' | 'error';
export type NotificationCenterLoadState = 'idle' | 'loading' | 'loaded' | 'error';

export interface NotificationCategoryMeta {
  readonly groupLabel: 'Orders' | 'Payments' | 'Delivery' | 'Inventory';
  readonly typeLabel: string;
  readonly icon: IconName;
  readonly badgeVariant: BadgeVariant;
}

export interface NotificationChannelMeta {
  readonly channelLabel: string;
  readonly deliveryNote: string | null;
  readonly isSimulatedExternal: boolean;
}

export interface NotificationActionLink {
  readonly label: string;
  readonly commands: readonly (string | number)[];
}

export interface NotificationTypeFilterOption {
  readonly value: NotificationType | '';
  readonly label: string;
}
