import { OrderDto, OrderItemDto } from './order.model';

export const DEFAULT_ORDER_HISTORY_PAGE = 0;
export const DEFAULT_ORDER_HISTORY_SIZE = 10;
export const ALLOWED_ORDER_HISTORY_SIZES = [5, 10, 20, 50] as const;

export type AllowedOrderHistorySize = (typeof ALLOWED_ORDER_HISTORY_SIZES)[number];

export interface OrderHistoryQuery {
  readonly page: number;
  readonly size: AllowedOrderHistorySize;
}

export interface ParsedOrderHistoryQuery {
  readonly query: OrderHistoryQuery;
  readonly needsNormalization: boolean;
}

export type OrderHistoryLoadState = 'idle' | 'loading' | 'loaded' | 'empty' | 'error';

export type OrderHistoryActionKind =
  | 'review-order'
  | 'view-confirmation'
  | 'payment-status'
  | 'status-only';

export interface OrderHistoryActionTarget {
  readonly kind: OrderHistoryActionKind;
  readonly label: string;
  readonly route: readonly (string | number)[];
  readonly isPrimary: boolean;
}

export interface OrderHistoryStatusBadge {
  readonly label: string;
  readonly variant: 'success' | 'warning' | 'error' | 'info' | 'neutral';
}

export interface OrderHistoryAttentionNotice {
  readonly variant: 'warning' | 'error' | 'info';
  readonly message: string;
}

export interface OrderHistoryItemPreview {
  readonly item: OrderItemDto;
  readonly imageSrc: string;
}

export interface OrderHistoryItemsSummary {
  readonly hasEmbeddedItems: boolean;
  readonly lineCount: number;
  readonly totalUnits: number;
  readonly previewItems: readonly OrderHistoryItemPreview[];
  readonly remainingLinesCount: number;
}

export interface OrderHistoryCardViewModel {
  readonly order: OrderDto;
  readonly lifecycleBadge: OrderHistoryStatusBadge;
  readonly paymentBadge: OrderHistoryStatusBadge;
  readonly attentionNotice: OrderHistoryAttentionNotice | null;
  readonly itemsSummary: OrderHistoryItemsSummary;
  readonly primaryAction: OrderHistoryActionTarget;
}
