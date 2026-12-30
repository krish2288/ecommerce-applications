import { inventoryPageFixture } from './admin-inventory-page.fixture';
import { ProductDto } from '../../catalog/data/product.model';
import { MAX_JAVA_INVENTORY_INT } from '../../inventory/data/inventory-api.service';
import { InventoryDto } from '../../inventory/data/inventory.model';
import {
  buildInventoryRows,
  calculateExpectedAvailableStock,
  calculatePhysicalStock,
  computeInventorySummary,
  detectThresholdSnapshotChange,
  inventoryPageView,
  parseInventoryPage,
  createDefaultAdminInventoryQuery,
  parseAdminInventoryList,
  parseAdminInventoryQueryParams,
  parseStrictNonNegativeIntInput,
  parseStrictPositiveIntInput,
  serializeAdminInventoryQueryParams,
} from './admin-inventory.utils';

function makeInv(overrides: Partial<InventoryDto> = {}): InventoryDto {
  return {
    id: 1,
    productId: 1,
    sku: 'ELEC-001',
    availableQuantity: 20,
    reservedQuantity: 4,
    reorderLevel: 10,
    warehouseLocation: 'Warehouse A',
    stockStatus: 'IN_STOCK',
    updatedAt: '2026-12-14T10:00:00',
    ...overrides,
  };
}

function makeProduct(id: number, sku: string, name: string): ProductDto {
  return {
    id,
    sku,
    name,
    description: null,
    price: 99,
    discountPercentage: 0,
    finalPrice: 99,
    categoryId: 1,
    categoryName: 'Electronics',
    brand: 'BREVIK',
    imageUrl: null,
    rating: null,
    status: 'ACTIVE',
    createdAt: '2026-12-01T00:00:00',
  };
}

describe('admin-inventory.utils', () => {
  it('validates inventory payloads and rejects malformed balances or duplicate productIds', () => {
    const valid = parseAdminInventoryList([
      makeInv({ productId: 1, sku: 'ELEC-001', availableQuantity: 5, reorderLevel: 5, stockStatus: 'LOW_STOCK' }),
      makeInv({ id: 2, productId: 2, sku: 'ELEC-002', availableQuantity: 0, reorderLevel: 5, stockStatus: 'OUT_OF_STOCK' }),
    ]);
    expect(valid).toHaveLength(2);

    // Duplicate productId
    expect(
      parseAdminInventoryList([makeInv({ productId: 1 }), makeInv({ id: 2, productId: 1 })]),
    ).toBeNull();

    // Negative balance
    expect(parseAdminInventoryList([makeInv({ availableQuantity: -1 })])).toBeNull();

    // Contradictory stockStatus
    expect(
      parseAdminInventoryList([
        makeInv({ availableQuantity: 0, reorderLevel: 10, stockStatus: 'LOW_STOCK' }),
      ]),
    ).toBeNull();
  });

  it('guards against Java 32-bit integer overflow and non-integer inputs', () => {
    expect(parseStrictPositiveIntInput('0')).toBeNull();
    expect(parseStrictPositiveIntInput('-5')).toBeNull();
    expect(parseStrictPositiveIntInput('1.5')).toBeNull();
    expect(parseStrictPositiveIntInput('25')).toBe(25);
    expect(parseStrictNonNegativeIntInput('0')).toBe(0);

    expect(calculateExpectedAvailableStock(10, 5)).toBe(15);
    expect(calculateExpectedAvailableStock(MAX_JAVA_INVENTORY_INT - 2, 5)).toBe('overflow');
    // Physical capacity boundary including reserved stock: MAX_INT - 10 avail + 10 reserved = full
    expect(calculateExpectedAvailableStock(MAX_JAVA_INVENTORY_INT - 10, 1, 10)).toBe('overflow');
    expect(calculateExpectedAvailableStock(MAX_JAVA_INVENTORY_INT - 11, 1, 10)).toBe(
      MAX_JAVA_INVENTORY_INT - 10,
    );
    expect(calculateExpectedAvailableStock(10, 5, -1)).toBeNull();
    expect(calculatePhysicalStock(MAX_JAVA_INVENTORY_INT - 1, 5)).toBe('overflow');
  });

  it('normalizes query parameters and computes out-of-range page recovery', () => {
    const parsed = parseAdminInventoryQueryParams({
      status: 'low_stock',
      warehouse: '  Warehouse A ',
      q: ['ELEC', 'extra'],
      sortBy: 'bogus',
      sortDir: 'DESC',
      page: '99',
      size: '20',
      unknownParam: 'ignored',
    });

    expect(parsed.needsNormalization).toBe(true);
    expect(parsed.query).toEqual({
      status: 'LOW_STOCK',
      warehouse: 'Warehouse A',
      q: 'ELEC',
      sortBy: 'productId',
      sortDir: 'desc',
      page: 99,
      size: 20,
    });

    expect(serializeAdminInventoryQueryParams(parsed.query)).toEqual({
      status: 'LOW_STOCK',
      warehouse: 'Warehouse A',
      q: 'ELEC',
      sortDir: 'desc',
      page: 99,
      size: 20,
    });

    const rows = buildInventoryRows(
      [makeInv({ productId: 1, stockStatus: 'LOW_STOCK', availableQuantity: 2, reorderLevel: 10 })],
      new Map(),
      false,
    );
    const paged = inventoryPageView([], inventoryPageFixture([], {
      totalElements: rows.length, totalPages: 1, number: parsed.query.page, size: parsed.query.size,
    }));
    expect(paged.totalFiltered).toBe(1);
    expect(paged.outOfRangeTargetPage).toBe(0);
    expect(paged.pagedRows).toHaveLength(0);
  });

  it('separates LOW_STOCK from OUT_OF_STOCK and only reports unprovisioned count when catalog scope is complete', () => {
    const inv = [
      makeInv({ productId: 1, sku: 'A', availableQuantity: 25, reservedQuantity: 3, reorderLevel: 10, stockStatus: 'IN_STOCK' }),
      makeInv({ id: 2, productId: 2, sku: 'B', availableQuantity: 4, reservedQuantity: 1, reorderLevel: 5, stockStatus: 'LOW_STOCK' }),
      makeInv({ id: 3, productId: 3, sku: 'C', availableQuantity: 0, reservedQuantity: 2, reorderLevel: 5, stockStatus: 'OUT_OF_STOCK' }),
    ];
    const products = [
      makeProduct(1, 'A', 'Prod A'),
      makeProduct(2, 'B', 'Prod B'),
      makeProduct(3, 'C', 'Prod C'),
      makeProduct(4, 'D', 'Prod D Unprovisioned'),
    ];

    const page = inventoryPageFixture(inv, { content: inv.slice(0, 1) });
    const summaryComplete = computeInventorySummary(page, products, true);
    expect(summaryComplete.totalRecords).toBe(3);
    expect(summaryComplete.inStockCount).toBe(1);
    expect(summaryComplete.lowStockCount).toBe(1);
    expect(summaryComplete.outOfStockCount).toBe(1);
    expect(summaryComplete.totalReservedUnits).toBe(6);
    expect(summaryComplete.unprovisionedCount).toBe(1);

    const summaryIncomplete = computeInventorySummary(page, products, false);
    expect(summaryIncomplete.unprovisionedCount).toBeNull();
  });

  it('rejects inconsistent metadata, duplicate rows and unknown provisioning IDs', () => {
    const page = inventoryPageFixture([makeInv()]);
    const query = createDefaultAdminInventoryQuery();
    const ids = new Set([1]);
    expect(parseInventoryPage(page, query, ids)).toEqual(page);
    expect(parseInventoryPage({ ...page, totalPages: 7 }, query, ids)).toBeNull();
    expect(parseInventoryPage({ ...page, totalElements: 2 }, query, ids)).toBeNull();
    expect(parseInventoryPage({ ...page, provisionedIds: [3] }, query, ids)).toBeNull();
    expect(parseInventoryPage({ ...page, provisionedIds: [] }, query, ids)).toBeNull();
    expect(parseInventoryPage(inventoryPageFixture([makeInv(), makeInv()]), query, ids)).toBeNull();
  });

  it('ignores timestamp precision differences on detectThresholdSnapshotChange while catching actual field drift', () => {
    const base = makeInv({ updatedAt: '2026-12-14T17:20:00.123456789' });
    const sameFromMysql = makeInv({ updatedAt: '2026-12-14T17:20:00' });
    expect(detectThresholdSnapshotChange(base, sameFromMysql)).toBe(false);

    expect(detectThresholdSnapshotChange(base, makeInv({ availableQuantity: 19 }))).toBe(true);
    expect(detectThresholdSnapshotChange(base, makeInv({ reservedQuantity: 5 }))).toBe(true);
    expect(detectThresholdSnapshotChange(base, makeInv({ reorderLevel: 12 }))).toBe(true);
    expect(detectThresholdSnapshotChange(base, makeInv({ warehouseLocation: 'WH-B' }))).toBe(true);
  });
});
