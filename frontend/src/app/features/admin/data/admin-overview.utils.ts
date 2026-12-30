import { PageResponse } from '../../../core/api/page-response.model';
import { CategoryDto } from '../../catalog/data/category.model';
import { ProductDto } from '../../catalog/data/product.model';
import { InventoryDto, InventoryStockStatus } from '../../inventory/data/inventory.model';
import { NotificationDto } from '../../notifications/data/notification.model';
import { OrderDashboardStatsDto } from '../../orders/data/order.model';
import { PaymentStatsDto } from '../../payments/data/payment.model';
import {
  ActiveCategoriesSummary,
  ActiveProductsSummary,
  FailedNotificationsSummary,
  LowStockSummary,
  OrderDashboardStatsSummary,
  PaymentStatsSummary,
} from './admin-overview.model';

export function parseNonNegativeSafeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function validateProductsSummary(
  raw: PageResponse<ProductDto> | null | undefined,
): ActiveProductsSummary | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.content)) {
    return null;
  }
  const totalElements = parseNonNegativeSafeInt(raw.totalElements);
  const totalPages = parseNonNegativeSafeInt(raw.totalPages);
  if (totalElements === null || totalPages === null || totalElements < raw.content.length) {
    return null;
  }
  return { activeProductsCount: totalElements };
}

export function validateCategoriesSummary(
  raw: readonly CategoryDto[] | null | undefined,
): ActiveCategoriesSummary | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const seenIds = new Set<number>();
  const names: string[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      return null;
    }
    const cat = entry as Partial<CategoryDto>;
    if (
      typeof cat.id !== 'number' ||
      !Number.isSafeInteger(cat.id) ||
      cat.id < 1 ||
      seenIds.has(cat.id) ||
      typeof cat.name !== 'string' ||
      cat.name.trim().length === 0
    ) {
      return null;
    }
    if (cat.status !== undefined && cat.status !== null && String(cat.status).toUpperCase() !== 'ACTIVE') {
      return null;
    }
    seenIds.add(cat.id);
    names.push(cat.name.trim());
  }

  return {
    activeCategoriesCount: raw.length,
    sampleCategoryNames: names.slice(0, 6),
  };
}

export function validateOrderDashboardStats(
  raw: OrderDashboardStatsDto | null | undefined,
): OrderDashboardStatsSummary | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as unknown as Record<string, unknown>;
  const totalOrders = parseNonNegativeSafeInt(r['totalOrders']);
  const pendingOrders = parseNonNegativeSafeInt(r['pendingOrders']);
  const confirmedOrders = parseNonNegativeSafeInt(r['confirmedOrders']);
  const processingOrders = parseNonNegativeSafeInt(r['processingOrders']);
  const shippedOrders = parseNonNegativeSafeInt(r['shippedOrders']);
  const deliveredOrders = parseNonNegativeSafeInt(r['deliveredOrders']);
  const cancelledOrders = parseNonNegativeSafeInt(r['cancelledOrders']);
  const failedOrders = parseNonNegativeSafeInt(r['failedOrders']);

  if (
    totalOrders === null ||
    pendingOrders === null ||
    confirmedOrders === null ||
    processingOrders === null ||
    shippedOrders === null ||
    deliveredOrders === null ||
    cancelledOrders === null ||
    failedOrders === null
  ) {
    return null;
  }

  const bucketSum =
    pendingOrders +
    confirmedOrders +
    processingOrders +
    shippedOrders +
    deliveredOrders +
    cancelledOrders +
    failedOrders;

  if (bucketSum > totalOrders) {
    return null;
  }

  return {
    totalOrders,
    pendingOrders,
    confirmedOrders,
    processingOrders,
    shippedOrders,
    deliveredOrders,
    cancelledOrders,
    failedOrders,
    unbucketedOrdersCount: totalOrders - bucketSum,
  };
}

function normalizeLowStockStatus(raw: unknown): InventoryStockStatus | null {
  if (raw === 'LOW_STOCK' || raw === 'OUT_OF_STOCK' || raw === 'IN_STOCK') {
    return raw;
  }
  return null;
}

export function validateLowStockSummary(
  page: PageResponse<InventoryDto> | null | undefined,
): LowStockSummary | null {
  const raw = page?.content;
  if (!page || page.number !== 0 || page.size !== 5 || !Array.isArray(raw) ||
      parseNonNegativeSafeInt(page.totalElements) === null ||
      raw.length !== Math.min(5, page.totalElements) ||
      page.totalPages !== Math.ceil(page.totalElements / 5)) {
    return null;
  }
  const seenProducts = new Set<number>();
  const sanitized: InventoryDto[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      return null;
    }
    const item = entry as Partial<InventoryDto>;
    const productId = parseNonNegativeSafeInt(item.productId);
    const availableQuantity = parseNonNegativeSafeInt(item.availableQuantity);
    const reservedQuantity = parseNonNegativeSafeInt(item.reservedQuantity);
    const reorderLevel = parseNonNegativeSafeInt(item.reorderLevel);
    const stockStatus =
      item.stockStatus === undefined || item.stockStatus === null
        ? 'LOW_STOCK'
        : normalizeLowStockStatus(item.stockStatus);

    if (
      productId === null ||
      productId < 1 ||
      seenProducts.has(productId) ||
      typeof item.sku !== 'string' ||
      item.sku.trim().length === 0 ||
      availableQuantity === null ||
      reservedQuantity === null ||
      reorderLevel === null ||
      stockStatus !== 'LOW_STOCK' || availableQuantity === 0 || availableQuantity > reorderLevel
    ) {
      return null;
    }

    seenProducts.add(productId);
    sanitized.push({
      id: typeof item.id === 'number' && Number.isSafeInteger(item.id) ? item.id : productId,
      productId,
      sku: item.sku.trim(),
      availableQuantity,
      reservedQuantity,
      reorderLevel,
      warehouseLocation: item.warehouseLocation ? String(item.warehouseLocation).trim() : null,
      stockStatus,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
    });
  }

  return {
    lowStockCount: page.totalElements,
    previewItems: sanitized,
  };
}

export function validatePaymentStats(
  raw: PaymentStatsDto | null | undefined,
): PaymentStatsSummary | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as unknown as Record<string, unknown>;
  const totalPayments = parseNonNegativeSafeInt(r['totalPayments']);
  const successfulPayments = parseNonNegativeSafeInt(r['successfulPayments']);
  const failedPayments = parseNonNegativeSafeInt(r['failedPayments']);
  const pendingPayments = parseNonNegativeSafeInt(r['pendingPayments']);
  const refundedPayments = parseNonNegativeSafeInt(r['refundedPayments']);

  if (
    totalPayments === null ||
    successfulPayments === null ||
    failedPayments === null ||
    pendingPayments === null ||
    refundedPayments === null
  ) {
    return null;
  }

  const bucketSum = successfulPayments + failedPayments + pendingPayments + refundedPayments;
  if (bucketSum > totalPayments) {
    return null;
  }

  return {
    totalPayments,
    successfulPayments,
    failedPayments,
    pendingPayments,
    refundedPayments,
    unbucketedPaymentsCount: totalPayments - bucketSum,
  };
}

export function validateFailedNotificationsSummary(
  raw: PageResponse<NotificationDto> | null | undefined,
): FailedNotificationsSummary | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.content)) {
    return null;
  }
  const totalElements = parseNonNegativeSafeInt(raw.totalElements);
  const totalPages = parseNonNegativeSafeInt(raw.totalPages);
  if (totalElements === null || totalPages === null || totalElements < raw.content.length) {
    return null;
  }

  let latestFailure: NotificationDto | null = null;
  let includesSimulated = false;

  for (const entry of raw.content) {
    if (!entry || typeof entry !== 'object') {
      return null;
    }
    const n = entry as Partial<NotificationDto>;
    if (
      typeof n.id !== 'number' ||
      !Number.isSafeInteger(n.id) ||
      n.id < 1 ||
      typeof n.title !== 'string' ||
      n.title.trim().length === 0 ||
      typeof n.deliveryStatus !== 'string' ||
      n.deliveryStatus !== 'FAILED'
    ) {
      return null;
    }
    if (n.simulated || n.channel === 'EMAIL' || n.channel === 'SMS') {
      includesSimulated = true;
    }
    if (!latestFailure) {
      latestFailure = entry;
    }
  }

  return {
    failedDeliveryCount: totalElements,
    latestFailure,
    includesSimulatedDelivery: includesSimulated,
  };
}
