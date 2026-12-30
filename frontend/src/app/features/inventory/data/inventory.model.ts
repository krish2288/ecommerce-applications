export type InventoryStockStatus = 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';

export interface InventoryDto {
  readonly id: number;
  readonly productId: number;
  readonly sku: string;
  readonly availableQuantity: number;
  readonly reservedQuantity: number;
  readonly reorderLevel: number;
  readonly warehouseLocation: string | null;
  readonly stockStatus: InventoryStockStatus;
  readonly updatedAt: string | null;
}

export interface InventoryTotals {
  readonly totalRecords: number;
  readonly inStockCount: number;
  readonly lowStockCount: number;
  readonly outOfStockCount: number;
  readonly totalAvailableUnits: number;
  readonly totalReservedUnits: number;
}

export interface InventoryPage {
  readonly content: readonly InventoryDto[];
  readonly number: number;
  readonly size: number;
  readonly totalElements: number;
  readonly totalPages: number;
  readonly totals: InventoryTotals;
  readonly warehouses: readonly string[];
  readonly provisionedIds: readonly number[];
}

export interface CreateInventoryRequest {
  readonly productId: number;
  readonly sku: string;
  readonly availableQuantity: number;
  readonly reorderLevel: number;
  readonly warehouseLocation?: string | null;
}

export interface AddStockRequest {
  readonly quantity: number;
}

/**
 * Threshold and warehouse update payload (`PUT /api/inventory/{productId}`).
 * Deliberately omits `availableQuantity` so administrative threshold edits cannot overwrite
 * concurrent reservations, releases, or additive stock replenishment under READ COMMITTED / REPEATABLE READ.
 */
export interface UpdateInventoryThresholdRequest {
  readonly reorderLevel: number;
  readonly warehouseLocation?: string | null;
}

export type InventoryLoadStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'not-found'
  | 'error';

export type AvailabilityCheckStatus =
  | 'idle'
  | 'checking'
  | 'verified'
  | 'error';

export type PdpAvailabilityKind =
  | 'checking'
  | 'in-stock'
  | 'out-of-stock'
  | 'insufficient-quantity'
  | 'inventory-unavailable'
  | 'service-unavailable'
  | 'product-unavailable';

export interface PdpAvailabilitySummary {
  readonly kind: PdpAvailabilityKind;
  readonly badgeLabel: string;
  readonly headline: string;
  readonly detail: string;
  readonly canPurchase: boolean;
  readonly canAdjustQuantity: boolean;
  readonly availableQuantity: number | null;
  readonly lowStock: boolean;
}
