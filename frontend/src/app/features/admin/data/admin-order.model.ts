import { KnownOrderStatus, OrderDashboardStatsDto, OrderDto } from '../../orders/data/order.model';
import { BadgeVariant } from '../../../shared/ui/badge/badge';

export type AdminOrderLookupMode = 'all' | 'order-number' | 'order-id' | 'customer-id';

export const ADMIN_ORDER_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
export const DEFAULT_ADMIN_ORDER_PAGE_SIZE = 20;

export interface AdminOrderQuery {
  readonly mode: AdminOrderLookupMode;
  readonly q: string;
  readonly page: number;
  readonly size: number;
}

export interface ParsedAdminOrderQueryResult {
  readonly query: AdminOrderQuery;
  readonly needsNormalization: boolean;
}

export interface AdminOrderBadgeInfo {
  readonly label: string;
  readonly variant: BadgeVariant;
}

export interface AdminOrderStatsSummary extends OrderDashboardStatsDto {
  readonly unbucketedOrdersCount: number;
}

export interface AdminOrderLifecycleAction {
  readonly kind: 'advance' | 'cancel';
  readonly targetStatus: KnownOrderStatus;
  readonly label: string;
  readonly variant: 'primary' | 'danger' | 'outline';
  readonly description: string;
  readonly confirmationTitle: string;
  readonly confirmationMessage: string;
  readonly confirmLabel: string;
}

export interface AdminOrderTransitionEvaluation {
  readonly nextStep: AdminOrderLifecycleAction | null;
  readonly cancelAction: AdminOrderLifecycleAction | null;
  readonly paidCancelBlocked: boolean;
  readonly reconciliationBlocked: boolean;
  readonly blockedReason: string | null;
}

export interface ValidatedAdminOrderPage {
  readonly content: readonly OrderDto[];
  readonly totalElements: number;
  readonly totalPages: number;
  readonly number: number;
  readonly size: number;
}
