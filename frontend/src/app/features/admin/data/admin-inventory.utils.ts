import { Params } from '@angular/router';
import { ProductDto } from '../../catalog/data/product.model';
import {
  InventoryDto,
  InventoryPage,
  InventoryStockStatus,
} from '../../inventory/data/inventory.model';
import { MAX_JAVA_INVENTORY_INT } from '../../inventory/data/inventory-api.service';
import {
  ADMIN_INVENTORY_MAX_SKU_LENGTH,
  ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH,
  ADMIN_INVENTORY_PAGE_SIZE_OPTIONS,
  AdminInventoryQuery,
  AdminInventoryRow,
  AdminInventorySortDir,
  AdminInventorySortField,
  AdminInventoryStatusFilter,
  AdminInventorySummaryMetrics,
  InventoryProduct,
  DEFAULT_ADMIN_INVENTORY_PAGE_SIZE,
  ParsedAdminInventoryQuery,
} from './admin-inventory.model';

const ALLOWED_PARAM_KEYS = new Set([
  'status',
  'warehouse',
  'q',
  'sortBy',
  'sortDir',
  'page',
  'size',
]);

const VALID_STATUS_FILTERS = new Set<AdminInventoryStatusFilter>([
  'ALL',
  'LOW_STOCK',
  'OUT_OF_STOCK',
  'IN_STOCK',
]);

const VALID_SORT_FIELDS = new Set<AdminInventorySortField>([
  'productId',
  'sku',
  'availableQuantity',
  'reservedQuantity',
  'reorderLevel',
  'updatedAt',
]);

const VALID_PAGE_SIZES = new Set<number>(ADMIN_INVENTORY_PAGE_SIZE_OPTIONS);
const MAX_KEYWORD_LENGTH = 100;

export function createDefaultAdminInventoryQuery(): AdminInventoryQuery {
  return {
    status: 'ALL',
    warehouse: '',
    q: '',
    sortBy: 'productId',
    sortDir: 'asc',
    page: 0,
    size: DEFAULT_ADMIN_INVENTORY_PAGE_SIZE,
  };
}

function readScalar(
  params: Record<string, unknown>,
  key: string,
): { readonly raw: string | null; readonly invalid: boolean } {
  if (!(key in params)) {
    return { raw: null, invalid: false };
  }
  const value = params[key];
  if (Array.isArray(value)) {
    return { raw: value.length > 0 ? String(value[0]) : null, invalid: true };
  }
  if (value === null || value === undefined) {
    return { raw: null, invalid: true };
  }
  return { raw: String(value), invalid: false };
}

export function parseNonNegativeSafeInt(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_JAVA_INVENTORY_INT
    ? value
    : null;
}

export function parsePositiveSafeInt(value: unknown): number | null {
  const n = parseNonNegativeSafeInt(value);
  return n !== null && n >= 1 ? n : null;
}

export function parseStrictPositiveIntInput(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  if (!/^[1-9]\d{0,9}$/.test(text)) {
    return null;
  }
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_JAVA_INVENTORY_INT
    ? parsed
    : null;
}

export function parseStrictNonNegativeIntInput(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  if (!/^\d{1,10}$/.test(text)) {
    return null;
  }
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_JAVA_INVENTORY_INT
    ? parsed
    : null;
}

export function calculateExpectedAvailableStock(
  currentAvailable: number,
  addQuantity: number | null,
  currentReserved = 0,
): number | 'overflow' | null {
  if (
    !Number.isSafeInteger(currentAvailable) ||
    currentAvailable < 0 ||
    !Number.isSafeInteger(currentReserved) ||
    currentReserved < 0 ||
    addQuantity === null ||
    !Number.isSafeInteger(addQuantity) ||
    addQuantity < 1
  ) {
    return null;
  }
  const maxAllowedAdd = MAX_JAVA_INVENTORY_INT - currentAvailable - currentReserved;
  if (addQuantity > maxAllowedAdd) {
    return 'overflow';
  }
  return currentAvailable + addQuantity;
}

export function calculatePhysicalStock(
  availableQuantity: number,
  reservedQuantity: number,
): number | 'overflow' {
  if (
    !Number.isSafeInteger(availableQuantity) ||
    !Number.isSafeInteger(reservedQuantity) ||
    availableQuantity < 0 ||
    reservedQuantity < 0
  ) {
    return 0;
  }
  if (availableQuantity > MAX_JAVA_INVENTORY_INT - reservedQuantity) {
    return 'overflow';
  }
  return availableQuantity + reservedQuantity;
}

export function deriveExpectedStockStatus(
  availableQuantity: number,
  reorderLevel: number,
): InventoryStockStatus {
  if (availableQuantity <= 0) {
    return 'OUT_OF_STOCK';
  }
  if (availableQuantity <= reorderLevel) {
    return 'LOW_STOCK';
  }
  return 'IN_STOCK';
}

export function validateInventoryDto(raw: unknown): InventoryDto | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as Partial<InventoryDto>;
  const id = parsePositiveSafeInt(candidate.id);
  const productId = parsePositiveSafeInt(candidate.productId);
  const availableQuantity = parseNonNegativeSafeInt(candidate.availableQuantity);
  const reservedQuantity = parseNonNegativeSafeInt(candidate.reservedQuantity);
  const reorderLevel = parseNonNegativeSafeInt(candidate.reorderLevel);

  if (
    productId === null ||
    typeof candidate.sku !== 'string' ||
    candidate.sku.trim().length === 0 ||
    candidate.sku.trim().length > ADMIN_INVENTORY_MAX_SKU_LENGTH ||
    availableQuantity === null ||
    reservedQuantity === null ||
    reorderLevel === null
  ) {
    return null;
  }

  const expectedStatus = deriveExpectedStockStatus(availableQuantity, reorderLevel);
  const rawStatus = candidate.stockStatus;
  if (rawStatus !== undefined && rawStatus !== null && rawStatus !== expectedStatus) {
    return null;
  }

  const warehouse =
    typeof candidate.warehouseLocation === 'string'
      ? candidate.warehouseLocation.trim()
      : candidate.warehouseLocation === null || candidate.warehouseLocation === undefined
        ? ''
        : null;
  if (warehouse === null || warehouse.length > ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH) {
    return null;
  }

  return {
    id: id ?? productId,
    productId,
    sku: candidate.sku.trim(),
    availableQuantity,
    reservedQuantity,
    reorderLevel,
    warehouseLocation: warehouse || null,
    stockStatus: expectedStatus,
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : null,
  };
}

/**
 * Validates an entire inventory collection payload, rejecting malformed envelopes or duplicate `productId` entries
 * instead of silently coercing corrupt balances.
 */
export function parseAdminInventoryList(raw: unknown): readonly InventoryDto[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const seenProducts = new Set<number>();
  const normalized: InventoryDto[] = [];

  for (const entry of raw) {
    const valid = validateInventoryDto(entry);
    if (!valid || seenProducts.has(valid.productId)) {
      return null;
    }
    seenProducts.add(valid.productId);
    normalized.push(valid);
  }
  return normalized;
}

export function buildInventoryRows(
  inventory: readonly InventoryDto[],
  catalogProductsById: ReadonlyMap<number, InventoryProduct>,
  catalogAvailable: boolean,
): readonly AdminInventoryRow[] {
  return inventory.map((inv) => {
    const product = catalogProductsById.get(inv.productId) ?? null;
    return {
      inventory: inv,
      product,
      enrichmentStatus: product ? 'matched' : catalogAvailable ? 'unavailable' : 'catalog-error',
    };
  });
}

export function parseInventoryPage(
  page: InventoryPage | null,
  query: AdminInventoryQuery,
  catalogIds: ReadonlySet<number>,
): InventoryPage | null {
  if (!page?.totals || !Array.isArray(page.warehouses) || !Array.isArray(page.provisionedIds)) {
    return null;
  }
  const { totals, totalElements, totalPages, number, size } = page;
  const counts = [totalElements, totals.totalRecords, totals.inStockCount, totals.lowStockCount,
    totals.outOfStockCount, totals.totalAvailableUnits, totals.totalReservedUnits];
  if (
    !counts.every((n) => Number.isSafeInteger(n) && n >= 0) ||
    totals.inStockCount + totals.lowStockCount + totals.outOfStockCount !== totals.totalRecords ||
    totalElements > totals.totalRecords || size !== query.size ||
    number !== Math.min(query.page, Math.floor(MAX_JAVA_INVENTORY_INT / size)) ||
    totalPages !== Math.ceil(totalElements / size) ||
    page.warehouses.some((w) => typeof w !== 'string' || !w.trim()) ||
    page.provisionedIds.some((id) => !catalogIds.has(id))
  ) {
    return null;
  }
  const content = parseAdminInventoryList(page.content);
  if (!content || content.length !== Math.min(size, Math.max(0, totalElements - number * size))) {
    return null;
  }
  const provisioned = new Set(page.provisionedIds);
  if (content.some((row) => catalogIds.has(row.productId) && !provisioned.has(row.productId))) {
    return null;
  }
  return { ...page, content };
}

export function computeInventorySummary(
  page: InventoryPage | null,
  catalogProducts: readonly ProductDto[],
  catalogScopeComplete: boolean,
): AdminInventorySummaryMetrics {
  const provisioned = new Set(page?.provisionedIds);
  return {
    ...(page?.totals ?? {
      totalRecords: 0, inStockCount: 0, lowStockCount: 0, outOfStockCount: 0,
      totalAvailableUnits: 0, totalReservedUnits: 0,
    }),
    unprovisionedCount: page && catalogScopeComplete
      ? catalogProducts.filter((p) => !provisioned.has(p.id)).length
      : null,
    catalogScopeComplete,
  };
}

export function parseAdminInventoryQueryParams(params: Params): ParsedAdminInventoryQuery {
  const defaults = createDefaultAdminInventoryQuery();
  let needsNormalization = Object.keys(params).some((key) => !ALLOWED_PARAM_KEYS.has(key));

  const statusEntry = readScalar(params, 'status');
  const normalizedStatusRaw = statusEntry.raw?.trim().toUpperCase() ?? '';
  const status: AdminInventoryStatusFilter = VALID_STATUS_FILTERS.has(
    normalizedStatusRaw as AdminInventoryStatusFilter,
  )
    ? (normalizedStatusRaw as AdminInventoryStatusFilter)
    : defaults.status;
  if (
    statusEntry.invalid ||
    (statusEntry.raw !== null && normalizedStatusRaw !== statusEntry.raw) ||
    (statusEntry.raw !== null &&
      !VALID_STATUS_FILTERS.has(normalizedStatusRaw as AdminInventoryStatusFilter)) ||
    (statusEntry.raw !== null && status === defaults.status)
  ) {
    needsNormalization = true;
  }

  const whEntry = readScalar(params, 'warehouse');
  const trimmedWh = whEntry.raw?.trim() ?? '';
  const warehouse =
    trimmedWh.length > ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH
      ? trimmedWh.slice(0, ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH)
      : trimmedWh;
  if (whEntry.invalid || (whEntry.raw !== null && (warehouse !== whEntry.raw || !warehouse))) {
    needsNormalization = true;
  }

  const qEntry = readScalar(params, 'q');
  const trimmedQ = qEntry.raw?.trim() ?? '';
  const q =
    trimmedQ.length > MAX_KEYWORD_LENGTH ? trimmedQ.slice(0, MAX_KEYWORD_LENGTH) : trimmedQ;
  if (qEntry.invalid || (qEntry.raw !== null && (q !== qEntry.raw || !q))) {
    needsNormalization = true;
  }

  const sortByEntry = readScalar(params, 'sortBy');
  const rawSortBy = sortByEntry.raw?.trim() ?? '';
  const sortBy: AdminInventorySortField = VALID_SORT_FIELDS.has(
    rawSortBy as AdminInventorySortField,
  )
    ? (rawSortBy as AdminInventorySortField)
    : defaults.sortBy;
  if (
    sortByEntry.invalid ||
    (sortByEntry.raw !== null &&
      !VALID_SORT_FIELDS.has(rawSortBy as AdminInventorySortField)) ||
    (sortByEntry.raw !== null && sortBy === defaults.sortBy)
  ) {
    needsNormalization = true;
  }

  const sortDirEntry = readScalar(params, 'sortDir');
  const rawSortDir = sortDirEntry.raw?.trim().toLowerCase() ?? '';
  const sortDir: AdminInventorySortDir =
    rawSortDir === 'asc' || rawSortDir === 'desc' ? rawSortDir : defaults.sortDir;
  if (
    sortDirEntry.invalid ||
    (sortDirEntry.raw !== null && rawSortDir !== 'asc' && rawSortDir !== 'desc') ||
    (sortDirEntry.raw !== null && sortDir === defaults.sortDir)
  ) {
    needsNormalization = true;
  }

  const pageEntry = readScalar(params, 'page');
  const parsedPage = parseStrictNonNegativeIntInput(pageEntry.raw);
  const page = parsedPage ?? defaults.page;
  if (
    pageEntry.invalid ||
    (pageEntry.raw !== null && parsedPage === null) ||
    (pageEntry.raw !== null && page === defaults.page)
  ) {
    needsNormalization = true;
  }

  const sizeEntry = readScalar(params, 'size');
  const parsedSize = parseStrictPositiveIntInput(sizeEntry.raw);
  const size = parsedSize !== null && VALID_PAGE_SIZES.has(parsedSize) ? parsedSize : defaults.size;
  if (
    sizeEntry.invalid ||
    (sizeEntry.raw !== null && (parsedSize === null || !VALID_PAGE_SIZES.has(parsedSize))) ||
    (sizeEntry.raw !== null && size === defaults.size)
  ) {
    needsNormalization = true;
  }

  return {
    query: { status, warehouse, q, sortBy, sortDir, page, size },
    needsNormalization,
  };
}

export function serializeAdminInventoryQueryParams(query: AdminInventoryQuery): Params {
  const defaults = createDefaultAdminInventoryQuery();
  const out: Params = {};
  if (query.status !== defaults.status) {
    out['status'] = query.status;
  }
  const wh = query.warehouse.trim();
  if (wh) {
    out['warehouse'] = wh;
  }
  const q = query.q.trim();
  if (q) {
    out['q'] = q;
  }
  if (query.sortBy !== defaults.sortBy) {
    out['sortBy'] = query.sortBy;
  }
  if (query.sortDir !== defaults.sortDir) {
    out['sortDir'] = query.sortDir;
  }
  if (query.page > 0) {
    out['page'] = query.page;
  }
  if (query.size !== defaults.size) {
    out['size'] = query.size;
  }
  return out;
}

export function hasActiveAdminInventoryFilters(query: AdminInventoryQuery): boolean {
  const defaults = createDefaultAdminInventoryQuery();
  return (
    query.status !== defaults.status ||
    query.warehouse.trim().length > 0 ||
    query.q.trim().length > 0
  );
}

export function inventoryPageView(
  rows: readonly AdminInventoryRow[],
  page: InventoryPage | null,
) {
  const totalPages = page?.totalPages ?? 0;
  const number = page?.number ?? 0;
  const safePage = Math.min(number, Math.max(0, totalPages - 1));
  return {
    pagedRows: rows,
    totalFiltered: page?.totalElements ?? 0,
    totalPages,
    safePage,
    outOfRangeTargetPage: number === safePage ? null : safePage,
  };
}

export function detectThresholdSnapshotChange(
  baseline: InventoryDto,
  latest: InventoryDto,
): boolean {
  return (
    baseline.reorderLevel !== latest.reorderLevel ||
    (baseline.warehouseLocation ?? null) !== (latest.warehouseLocation ?? null) ||
    baseline.availableQuantity !== latest.availableQuantity ||
    baseline.reservedQuantity !== latest.reservedQuantity
  );
}
