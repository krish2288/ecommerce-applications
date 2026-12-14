import { InventoryDto } from '../../inventory/data/inventory.model';
import { NotificationDto } from '../../notifications/data/notification.model';
import { OrderDashboardStatsDto } from '../../orders/data/order.model';
import { PaymentStatsDto } from '../../payments/data/payment.model';

export type AdminMetricStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'stale'
  | 'unavailable'
  | 'malformed'
  | 'unauthorized';

export type AdminDomainKey =
  | 'products'
  | 'categories'
  | 'orders'
  | 'inventory'
  | 'payments'
  | 'notifications';

export interface AdminMetricSlot<T> {
  readonly status: AdminMetricStatus;
  readonly refreshing: boolean;
  readonly data: T | null;
  readonly lastUpdatedAt: string | null;
  readonly errorMessage: string | null;
  readonly httpStatus: number | null;
}

export interface ActiveProductsSummary {
  readonly activeProductsCount: number;
}

export interface ActiveCategoriesSummary {
  readonly activeCategoriesCount: number;
  readonly sampleCategoryNames: readonly string[];
}

export interface LowStockSummary {
  readonly lowStockCount: number;
  readonly previewItems: readonly InventoryDto[];
}

export interface OrderDashboardStatsSummary extends OrderDashboardStatsDto {
  readonly unbucketedOrdersCount: number;
}

export interface PaymentStatsSummary extends PaymentStatsDto {
  readonly unbucketedPaymentsCount: number;
}

export interface FailedNotificationsSummary {
  readonly failedDeliveryCount: number;
  readonly latestFailure: NotificationDto | null;
  readonly includesSimulatedDelivery: boolean;
}

export interface AdminOverviewSlots {
  readonly products: AdminMetricSlot<ActiveProductsSummary>;
  readonly categories: AdminMetricSlot<ActiveCategoriesSummary>;
  readonly orders: AdminMetricSlot<OrderDashboardStatsSummary>;
  readonly inventory: AdminMetricSlot<LowStockSummary>;
  readonly payments: AdminMetricSlot<PaymentStatsSummary>;
  readonly notifications: AdminMetricSlot<FailedNotificationsSummary>;
}

export function createInitialMetricSlot<T>(): AdminMetricSlot<T> {
  return {
    status: 'idle',
    refreshing: false,
    data: null,
    lastUpdatedAt: null,
    errorMessage: null,
    httpStatus: null,
  };
}
