import { ProductDto } from '../../catalog/data/product.model';
import { InventoryDto, InventoryStockStatus } from '../../inventory/data/inventory.model';

export type AdminInventoryStatusFilter = 'ALL' | InventoryStockStatus;

export type AdminInventorySortField =
  | 'productId'
  | 'sku'
  | 'availableQuantity'
  | 'reservedQuantity'
  | 'reorderLevel'
  | 'updatedAt';

export type AdminInventorySortDir = 'asc' | 'desc';

export const ADMIN_INVENTORY_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
export const DEFAULT_ADMIN_INVENTORY_PAGE_SIZE = 10;
export const ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH = 100;
export const ADMIN_INVENTORY_MAX_SKU_LENGTH = 50;

export interface AdminInventoryQuery {
  readonly status: AdminInventoryStatusFilter;
  readonly warehouse: string;
  readonly q: string;
  readonly sortBy: AdminInventorySortField;
  readonly sortDir: AdminInventorySortDir;
  readonly page: number;
  readonly size: number;
}

export interface ParsedAdminInventoryQuery {
  readonly query: AdminInventoryQuery;
  readonly needsNormalization: boolean;
}

export type CatalogEnrichmentStatus = 'matched' | 'unavailable' | 'catalog-error';

export interface AdminInventoryRow {
  readonly inventory: InventoryDto;
  readonly product: ProductDto | null;
  readonly enrichmentStatus: CatalogEnrichmentStatus;
}

export interface AdminInventorySummaryMetrics {
  readonly totalRecords: number;
  readonly inStockCount: number;
  readonly lowStockCount: number;
  readonly outOfStockCount: number;
  readonly totalAvailableUnits: number;
  readonly totalReservedUnits: number;
  readonly unprovisionedCount: number | null;
  readonly catalogScopeComplete: boolean;
}

export type AdminInventoryDrawerMode = 'closed' | 'provision' | 'adjust';

export type AdminInventoryMutationKind = 'provision' | 'add-stock' | 'update-threshold';

export type ProvisionEligibilityKind =
  | 'idle'
  | 'checking'
  | 'eligible-absent'
  | 'already-provisioned'
  | 'verification-error';

export interface ProvisionEligibilityState {
  readonly productId: number;
  readonly kind: ProvisionEligibilityKind;
  readonly message: string;
  readonly existingInventory: InventoryDto | null;
}

export interface AdminInventoryAmbiguousState {
  readonly operation: AdminInventoryMutationKind;
  readonly productId: number;
  readonly sku: string;
  readonly requestedQuantity?: number;
  readonly baselineAvailable?: number;
  readonly requestedReorderLevel?: number;
  readonly requestedWarehouse?: string | null;
  readonly message: string;
  readonly reconciled: boolean;
  readonly resolutionStatus:
    | 'pending'
    | 'confirmed'
    | 'conflict'
    | 'absent'
    | 'uncertain-refreshed'
    | 'unresolved';
  readonly resolutionNote: string | null;
  readonly allowRetry: boolean;
  readonly latestInventory: InventoryDto | null;
}

export interface AdminInventoryThresholdConflictState {
  readonly message: string;
  readonly latestInventory: InventoryDto;
}
