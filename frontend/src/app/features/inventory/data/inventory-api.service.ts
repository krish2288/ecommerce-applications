import { inject, Injectable } from '@angular/core';
import { map, Observable, throwError } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { InventoryDto, InventoryStockStatus } from './inventory.model';

function isValidPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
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

/**
 * Gateway inventory API adapter for public PDP stock verification and admin low-stock reads.
 * Excludes all internal reservation/deduction endpoints and overview mutations by design.
 */
@Injectable({ providedIn: 'root' })
export class InventoryApiService {
  private readonly api = inject(ApiClient);

  getInventoryByProductId(productId: number): Observable<InventoryDto> {
    if (!isValidPositiveInteger(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }

    return this.api.get<InventoryDto>(`/inventory/${productId}`).pipe(
      map((res) => {
        if (!res.data) {
          throw new Error('Inventory response did not contain stock details.');
        }
        const availableQuantity = Math.max(0, Math.trunc(res.data.availableQuantity ?? 0));
        const reservedQuantity = Math.max(0, Math.trunc(res.data.reservedQuantity ?? 0));
        const reorderLevel = Math.max(0, Math.trunc(res.data.reorderLevel ?? 10));

        return {
          ...res.data,
          availableQuantity,
          reservedQuantity,
          reorderLevel,
          warehouseLocation: res.data.warehouseLocation?.trim() || null,
          stockStatus: normalizeStockStatus(
            res.data.stockStatus,
            availableQuantity,
            reorderLevel,
          ),
        };
      }),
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

  /** Raw low-stock inventory items (`GET /api/inventory/low-stock`, ADMIN role). */
  getLowStockItems(): Observable<readonly InventoryDto[] | null> {
    return this.api
      .get<readonly InventoryDto[]>('/inventory/low-stock')
      .pipe(map((res) => res.data ?? null));
  }
}
