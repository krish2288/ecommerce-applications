import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiError } from '../../../core/errors/api-error.model';
import { InventoryApiService } from './inventory-api.service';
import { InventoryDto } from './inventory.model';

describe('InventoryApiService', () => {
  const sampleInventory: InventoryDto = {
    id: 1,
    productId: 1,
    sku: 'ELEC-001',
    availableQuantity: 24,
    reservedQuantity: 2,
    reorderLevel: 5,
    warehouseLocation: 'WH-A-01',
    stockStatus: 'IN_STOCK',
    updatedAt: '2026-04-12T10:00:00Z',
  };

  it('requests only five low-stock records from the paged inventory route', () => {
    const get = vi.fn(() => of({ data: null }));
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ApiClient, useValue: { get } }],
    });
    TestBed.inject(InventoryApiService).getLowStockPreview().subscribe();
    expect(get).toHaveBeenCalledExactlyOnceWith('/inventory/paged', {
      params: { page: 0, size: 5, lowStockOnly: true, sortBy: 'productId', sortDir: 'asc' },
    });
  });

  it('calls GET /inventory/{productId} and GET /inventory/check/{productId} via ApiClient', () => {
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/1') {
        return of({ success: true, message: 'OK', data: sampleInventory, timestamp: '' });
      }
      if (endpoint === '/inventory/check/1') {
        return of({ success: true, message: 'OK', data: true, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: false, timestamp: '' });
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    });

    const service = TestBed.inject(InventoryApiService);

    let loaded: InventoryDto | undefined;
    service.getInventoryByProductId(1).subscribe((inv) => {
      loaded = inv;
    });
    expect(getSpy).toHaveBeenCalledWith('/inventory/1');
    expect(loaded?.availableQuantity).toBe(24);
    expect(loaded?.stockStatus).toBe('IN_STOCK');

    let available: boolean | undefined;
    service.checkAvailability(1, 3).subscribe((res) => {
      available = res;
    });
    expect(getSpy).toHaveBeenCalledWith('/inventory/check/1', { params: { quantity: 3 } });
    expect(available).toBe(true);
  });

  it('rejects malformed product IDs and non-positive quantities before issuing HTTP calls', () => {
    const getSpy = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    });

    const service = TestBed.inject(InventoryApiService);

    let invError = '';
    service.getInventoryByProductId(0).subscribe({
      error: (err: Error) => {
        invError = err.message;
      },
    });
    expect(invError).toContain('positive integer');

    let checkError = '';
    service.checkAvailability(1, -2).subscribe({
      error: (err: Error) => {
        checkError = err.message;
      },
    });
    expect(checkError).toContain('positive integer');
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('propagates 404 and 503 ApiError responses without masking failures', () => {
    const notFoundError = new ApiError({
      kind: 'NOT_FOUND',
      status: 404,
      errorCode: 'RESOURCE_NOT_FOUND',
      message: 'Inventory not found for product: 99',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/inventory/99',
      isNetworkError: false,
    });
    const serviceError = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: 'Inventory service unavailable',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/inventory/1',
      isNetworkError: false,
    });

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/99') {
        return throwError(() => notFoundError);
      }
      return throwError(() => serviceError);
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    });

    const service = TestBed.inject(InventoryApiService);

    let captured404: unknown;
    service.getInventoryByProductId(99).subscribe({
      error: (err) => {
        captured404 = err;
      },
    });
    expect((captured404 as ApiError).status).toBe(404);

    let captured503: unknown;
    service.checkAvailability(1, 2).subscribe({
      error: (err) => {
        captured503 = err;
      },
    });
    expect((captured503 as ApiError).status).toBe(503);
  });

  it('supports createInventory, addStock, and threshold-only updateInventoryThreshold without availableQuantity overwrite', () => {
    const postSpy = vi.fn().mockReturnValue(
      of({ success: true, message: 'OK', data: sampleInventory, timestamp: '' }),
    );
    const putSpy = vi.fn().mockReturnValue(
      of({
        success: true,
        message: 'OK',
        data: { ...sampleInventory, reorderLevel: 8, warehouseLocation: 'WH-B' },
        timestamp: '',
      }),
    );

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: vi.fn(), post: postSpy, put: putSpy } },
      ],
    });

    const service = TestBed.inject(InventoryApiService);

    service
      .createInventory({
        productId: 40,
        sku: '  ELEC-040 ',
        availableQuantity: 10,
        reorderLevel: 5,
        warehouseLocation: ' Warehouse A ',
      })
      .subscribe();
    expect(postSpy).toHaveBeenCalledWith('/inventory', {
      productId: 40,
      sku: 'ELEC-040',
      availableQuantity: 10,
      reorderLevel: 5,
      warehouseLocation: 'Warehouse A',
    });

    service.addStock(1, 5).subscribe();
    expect(postSpy).toHaveBeenCalledWith('/inventory/1/add-stock', { quantity: 5 });

    service
      .updateInventoryThreshold(1, { reorderLevel: 8, warehouseLocation: ' WH-B ' })
      .subscribe();
    expect(putSpy).toHaveBeenCalledWith('/inventory/1', {
      reorderLevel: 8,
      warehouseLocation: 'WH-B',
    });
  });
});
