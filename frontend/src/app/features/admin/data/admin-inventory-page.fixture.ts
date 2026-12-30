import { InventoryDto, InventoryPage } from '../../inventory/data/inventory.model';

export function inventoryPageFixture(rows: readonly InventoryDto[], changes: Partial<InventoryPage> = {}): InventoryPage {
  return {
    content: rows,
    size: 10,
    number: 0,
    totalElements: rows.length,
    totalPages: Math.ceil(rows.length / 10),
    totals: {
      totalRecords: rows.length,
      inStockCount: rows.filter((row) => row.stockStatus === 'IN_STOCK').length,
      lowStockCount: rows.filter((row) => row.stockStatus === 'LOW_STOCK').length,
      outOfStockCount: rows.filter((row) => row.stockStatus === 'OUT_OF_STOCK').length,
      totalAvailableUnits: rows.reduce((n, row) => n + row.availableQuantity, 0),
      totalReservedUnits: rows.reduce((n, row) => n + row.reservedQuantity, 0),
    },
    warehouses: [...new Set(rows.map((row) => row.warehouseLocation).filter((w): w is string => !!w))],
    provisionedIds: rows.map((row) => row.productId),
    ...changes,
  };
}
