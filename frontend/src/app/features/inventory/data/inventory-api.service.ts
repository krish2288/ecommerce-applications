import { inject, Injectable } from '@angular/core';
import { map, Observable, throwError } from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { ApiClient } from '../../../core/api/api-client';
import {
  CreateInventoryRequest,
  InventoryDto,
  InventoryPage,
  InventoryStockStatus,
  UpdateInventoryThresholdRequest,
} from './inventory.model';

export const MAX_JAVA_INVENTORY_INT = 2_147_483_647;

function isValidPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_JAVA_INVENTORY_INT;
}

function isValidNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_JAVA_INVENTORY_INT;
}

function normalizeStockStatus(
  status: unknown,
  availableQuantity: number,
  reorderLevel: number,
): InventoryStockStatus {
  if (status === 'IN_STOCK' || status === 'LOW_STOCK' || status === 'OUT_OF_STOCK') {
    return status;
  }
  if (availableQuantity <= 0) {
    return 'OUT_OF_STOCK';
  }
  if (availableQuantity <= reorderLevel) {
    return 'LOW_STOCK';
  }
  return 'IN_STOCK';
}

function mapSingleInventoryDto(raw: InventoryDto | null | undefined, emptyMessage: string): InventoryDto {
  if (!raw || typeof raw !== 'object' || typeof raw.productId !== 'number') {
    throw new Error(emptyMessage);
  }
  const availableQuantity = Math.max(0, Math.trunc(raw.availableQuantity ?? 0));
  const reservedQuantity = Math.max(0, Math.trunc(raw.reservedQuantity ?? 0));
  const reorderLevel = Math.max(0, Math.trunc(raw.reorderLevel ?? 10));

  return {
    ...raw,
    availableQuantity,
    reservedQuantity,
    reorderLevel,
    warehouseLocation: raw.warehouseLocation?.trim() || null,
    stockStatus: normalizeStockStatus(
      raw.stockStatus,
      availableQuantity,
      reorderLevel,
    ),
  };
}

/**
 * Gateway inventory API adapter for public PDP stock verification and admin inventory operations.
 * Excludes all internal reservation/deduction endpoints and unsafe absolute stock overwrites.
 */
@Injectable({ providedIn: 'root' })
export class InventoryApiService {
  private readonly api = inject(ApiClient);

  getInventoryByProductId(productId: number): Observable<InventoryDto> {
    if (!isValidPositiveInteger(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }

    return this.api.get<InventoryDto>(`/inventory/${productId}`).pipe(
      map((res) =>
        mapSingleInventoryDto(res.data, 'Inventory response did not contain stock details.'),
      ),
    );
  }

  checkAvailability(productId: number, quantity: number): Observable<boolean> {
    if (!isValidPositiveInteger(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }
    if (!isValidPositiveInteger(quantity)) {
      return throwError(() => new Error('Quantity must be a positive integer.'));
    }

    return this.api
      .get<boolean>(`/inventory/check/${productId}`, {
        params: { quantity },
      })
      .pipe(map((res) => res.data === true));
  }

  getAdminPage(query: {
    page: number; size: number; sortBy: string; sortDir: string;
    search: string; warehouse: string; status: string;
    catalogIds: readonly number[]; nameMatches: readonly number[];
  }): Observable<InventoryPage | null> {
    return this.api.post<InventoryPage>('/inventory/paged', query).pipe(map((res) => res.data ?? null));
  }

  getProvisionedIds(productIds: readonly number[]): Observable<ReadonlySet<number>> {
    return this.api.post<readonly number[]>('/inventory/provisioned', { productIds }).pipe(
      map(({ data }) => {
        if (!Array.isArray(data) || data.some((id) => !productIds.includes(id))) {
          throw new Error('Unable to verify provisioned products.');
        }
        return new Set<number>(data);
      }),
    );
  }

  getLowStockPreview(): Observable<PageResponse<InventoryDto> | null> {
    return this.api.get<PageResponse<InventoryDto>>('/inventory/paged', {
      params: { page: 0, size: 5, lowStockOnly: true, sortBy: 'productId', sortDir: 'asc' },
    }).pipe(map((res) => res.data ?? null));
  }

  /** Provisions an initial inventory record for a catalog product (`POST /api/inventory`, `ROLE_ADMIN`, zero auto-retry). */
  createInventory(request: CreateInventoryRequest): Observable<InventoryDto> {
    if (!isValidPositiveInteger(request.productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }
    const sku = request.sku.trim();
    if (!sku || sku.length > 50) {
      return throwError(() => new Error('SKU is required and must be 1–50 characters.'));
    }
    if (!isValidNonNegativeInteger(request.availableQuantity)) {
      return throwError(() => new Error('Initial available quantity must be a non-negative integer.'));
    }
    if (!isValidNonNegativeInteger(request.reorderLevel)) {
      return throwError(() => new Error('Reorder level must be a non-negative integer.'));
    }
    const warehouse = request.warehouseLocation?.trim() || null;
    if (warehouse && warehouse.length > 100) {
      return throwError(() => new Error('Warehouse location must not exceed 100 characters.'));
    }

    return this.api
      .post<InventoryDto>('/inventory', {
        productId: request.productId,
        sku,
        availableQuantity: request.availableQuantity,
        reorderLevel: request.reorderLevel,
        warehouseLocation: warehouse,
      })
      .pipe(
        map((res) =>
          mapSingleInventoryDto(res.data, 'Inventory response did not contain created stock record.'),
        ),
      );
  }

  /** Atomically adds incoming stock under pessimistic row lock (`POST /api/inventory/{productId}/add-stock`, zero auto-retry). */
  addStock(productId: number, quantity: number): Observable<InventoryDto> {
    if (!isValidPositiveInteger(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }
    if (!isValidPositiveInteger(quantity)) {
      return throwError(() => new Error('Added stock quantity must be at least 1.'));
    }

    return this.api
      .post<InventoryDto>(`/inventory/${productId}/add-stock`, { quantity })
      .pipe(
        map((res) =>
          mapSingleInventoryDto(res.data, 'Inventory response did not contain updated stock balance.'),
        ),
      );
  }

  /** Updates reorder threshold and warehouse location without sending `availableQuantity` (`PUT /api/inventory/{productId}`). */
  updateInventoryThreshold(
    productId: number,
    request: UpdateInventoryThresholdRequest,
  ): Observable<InventoryDto> {
    if (!isValidPositiveInteger(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }
    if (!isValidNonNegativeInteger(request.reorderLevel)) {
      return throwError(() => new Error('Reorder level must be a non-negative integer.'));
    }
    const trimmedWarehouse =
      request.warehouseLocation !== undefined ? request.warehouseLocation?.trim() ?? '' : undefined;
    if (trimmedWarehouse !== undefined && trimmedWarehouse.length > 100) {
      return throwError(() => new Error('Warehouse location must not exceed 100 characters.'));
    }

    const body: UpdateInventoryThresholdRequest = {
      reorderLevel: request.reorderLevel,
      ...(trimmedWarehouse !== undefined ? { warehouseLocation: trimmedWarehouse } : {}),
    };

    return this.api
      .put<InventoryDto>(`/inventory/${productId}`, body)
      .pipe(
        map((res) =>
          mapSingleInventoryDto(res.data, 'Inventory response did not contain updated threshold settings.'),
        ),
      );
  }
}
