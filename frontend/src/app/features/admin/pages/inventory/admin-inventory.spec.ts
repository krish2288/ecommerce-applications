import { inventoryPageFixture } from '../../data/admin-inventory-page.fixture';
import { OverlayContainer } from '@angular/cdk/overlay';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { InventoryDto } from '../../../inventory/data/inventory.model';
import { AdminInventoryMutationRegistry } from '../../data/admin-inventory-mutation-registry.service';
import { ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY } from '../../data/admin-inventory-mutation-registry.service';
import { AdminInventoryPage } from './admin-inventory';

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

describe('AdminInventoryPage', () => {
  let fixture: ComponentFixture<AdminInventoryPage>;
  let overlayContainer: OverlayContainer;

  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
    overlayContainer?.ngOnDestroy();
  });

  function setup(records: readonly InventoryDto[] = [
    makeInv({ id: 1, productId: 1, sku: 'ELEC-001', availableQuantity: 20, reservedQuantity: 4, reorderLevel: 10, stockStatus: 'IN_STOCK' }),
    makeInv({ id: 2, productId: 2, sku: 'ELEC-002', availableQuantity: 3, reservedQuantity: 1, reorderLevel: 10, stockStatus: 'LOW_STOCK', warehouseLocation: 'Warehouse B' }),
    makeInv({ id: 3, productId: 3, sku: 'ELEC-003', availableQuantity: 0, reservedQuantity: 2, reorderLevel: 5, stockStatus: 'OUT_OF_STOCK', warehouseLocation: 'Warehouse B' }),
  ]) {
    let mutableRecord1 = records[0] ? { ...records[0] } : null;
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Admin',
      role: 'ADMIN',
    });

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products') {
        return of({
          success: true,
          message: 'OK',
          data: {
            content: [
              { id: 1, sku: 'ELEC-001', name: 'Studio Headphones', status: 'ACTIVE', price: 199, discountPercentage: 0, finalPrice: 199, categoryId: 1, categoryName: 'Electronics', brand: 'BREVIK', description: null, imageUrl: null, rating: null, createdAt: '' },
              { id: 2, sku: 'ELEC-002', name: 'DAC Amplifier', status: 'ACTIVE', price: 299, discountPercentage: 0, finalPrice: 299, categoryId: 1, categoryName: 'Electronics', brand: 'BREVIK', description: null, imageUrl: null, rating: null, createdAt: '' },
              { id: 4, sku: 'ELEC-004', name: 'Portable Charger', status: 'ACTIVE', price: 59, discountPercentage: 0, finalPrice: 59, categoryId: 1, categoryName: 'Electronics', brand: 'BREVIK', description: null, imageUrl: null, rating: null, createdAt: '' },
            ],
            number: 0,
            size: 100,
            totalElements: 3,
            totalPages: 1,
            first: true,
            last: true,
            empty: false,
          },
          timestamp: '',
        });
      }
      if (endpoint === '/inventory/1') {
        return of({ success: true, message: 'OK', data: mutableRecord1, timestamp: '' });
      }
      if (endpoint === '/inventory/4') {
        return throwError(() => new ApiError({
          kind: 'NOT_FOUND',
          status: 404,
          errorCode: 'RESOURCE_NOT_FOUND',
          message: 'Not found',
          fieldErrors: null,
          requestId: null,
          timestamp: null,
          path: '/inventory/4',
          isNetworkError: false,
        }));
      }
      return of({ success: true, message: 'OK', data: null, timestamp: '' });
    });

    const postSpy = vi.fn().mockImplementation((endpoint: string, body: Record<string, unknown>) => {
      if (endpoint === '/inventory/paged') {
        const list = mutableRecord1 ? [mutableRecord1, ...records.slice(1)] : [];
        return of({ data: inventoryPageFixture(list, {
          provisionedIds: list.map((r) => r.productId).filter((id) => [1, 2, 4].includes(id)),
        }) });
      }
      if (endpoint === '/inventory') {
        return of({
          success: true,
          message: 'Created',
          data: makeInv({
            id: 10,
            productId: Number(body['productId']),
            sku: String(body['sku']),
            availableQuantity: Number(body['availableQuantity']),
            reservedQuantity: 0,
            reorderLevel: Number(body['reorderLevel']),
            warehouseLocation: (body['warehouseLocation'] as string | null) ?? null,
            stockStatus: Number(body['availableQuantity']) === 0 ? 'OUT_OF_STOCK' : 'IN_STOCK',
          }),
          timestamp: '',
        });
      }
      mutableRecord1 = makeInv({ availableQuantity: (mutableRecord1?.availableQuantity ?? 20) + Number(body['quantity']) });
      return of({
        success: true,
        message: 'Added',
        data: mutableRecord1,
        timestamp: '',
      });
    });

    const putSpy = vi.fn().mockImplementation((_endpoint: string, body: Record<string, unknown>) => {
      mutableRecord1 = makeInv({
        ...(mutableRecord1 ?? {}),
        reorderLevel: Number(body['reorderLevel'] ?? 10),
        warehouseLocation: (body['warehouseLocation'] as string | null) ?? null,
      });
      return of({
        success: true,
        message: 'Updated',
        data: mutableRecord1,
        timestamp: '',
      });
    });

    TestBed.configureTestingModule({
      imports: [AdminInventoryPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([{ path: 'admin/inventory', component: AdminInventoryPage }]),
        AdminInventoryMutationRegistry,
        {
          provide: ApiClient,
          useValue: { get: getSpy, post: postSpy, put: putSpy, delete: vi.fn() },
        },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
            getValidToken: () => 'admin-jwt',
          },
        },
      ],
    });

    overlayContainer = TestBed.inject(OverlayContainer);
    fixture = TestBed.createComponent(AdminInventoryPage);
    return {
      fixture,
      getSpy,
      postSpy,
      putSpy,
      router: TestBed.inject(Router),
    };
  }

  afterEach(() => {
    overlayContainer?.ngOnDestroy();
  });

  it('renders inventory summary metrics, simplified operational copy, and read-only reserved values', async () => {
    const { fixture } = setup();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Inventory Management');
    expect(text).toContain('Manage available stock, reorder levels, and warehouse locations.');
    expect(text).not.toContain('GET /api/inventory');
    expect(text).not.toContain('Kafka');
    expect(text).toContain('Studio Headphones');
    expect(text).toContain('DAC Amplifier');
    expect(text).toContain('Total Stock');
    expect(text).toContain('Reorder');
    // Product #3 is absent from catalog list -> honest metadata unavailable fallback
    expect(text).toContain('Product #3');
    expect(text).toContain('Catalog match unavailable');
    expect(text).toContain('1 unprovisioned catalog SKU(s)');
  });

  it('formats max-capacity physical inventory quantities cleanly in the inventory table', async () => {
    const { fixture } = setup([
      makeInv({
        id: 1,
        productId: 1,
        sku: 'ELEC-001',
        availableQuantity: 2147483637,
        reservedQuantity: 10,
        reorderLevel: 5,
        stockStatus: 'IN_STOCK',
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('2,147,483,637');
    expect(text).toContain('2,14,74,83,647');
  });

  it('opens provisioning drawer, checks 404 eligibility, and submits initial stock', async () => {
    const { fixture, postSpy } = setup();
    await fixture.whenStable();
    fixture.detectChanges();

    const initBtn = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((b) => b.textContent?.includes('Initialize Inventory'));
    expect(initBtn).toBeTruthy();
    initBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const overlay = overlayContainer.getContainerElement();
    const select = overlay.querySelector('select[name="productId"]') as HTMLSelectElement;
    expect(select).toBeTruthy();
    select.value = '4';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(overlay.textContent).toContain('Verified absent in Inventory Service (404)');

    const submitBtn = Array.from(overlay.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((b) => b.textContent?.includes('Initialize Inventory'));
    expect(submitBtn?.disabled).toBe(false);
    submitBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(postSpy).toHaveBeenCalledWith('/inventory', expect.objectContaining({
      productId: 4,
      sku: 'ELEC-004',
      availableQuantity: 10,
      reorderLevel: 10,
    }));
  });

  it('opens stock adjustment drawer, previews additive stock, and saves threshold without availableQuantity', async () => {
    const { fixture, postSpy, putSpy } = setup();
    await fixture.whenStable();
    fixture.detectChanges();

    const manageBtn = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((b) => b.textContent?.includes('Manage Stock'));
    expect(manageBtn).toBeTruthy();
    manageBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const overlay = overlayContainer.getContainerElement();
    expect(overlay.textContent).toContain('Reserved Stock');
    expect(overlay.textContent).toContain('Available Stock');
    expect(overlay.textContent).not.toContain('POST /api/inventory');
    expect(overlay.textContent).not.toContain('PUT /api/inventory');
    expect(overlay.textContent).toContain('30 units'); // 20 + default 10 preview

    const addBtn = Array.from(overlay.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((b) => b.textContent?.includes('Confirm Add +10 Units'));
    expect(addBtn).toBeTruthy();
    addBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(postSpy).toHaveBeenCalledWith('/inventory/1/add-stock', { quantity: 10 });

    const saveThresholdBtn = Array.from(overlay.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((b) => b.textContent?.includes('Save Threshold & Location'));
    expect(saveThresholdBtn).toBeTruthy();
    saveThresholdBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(putSpy).toHaveBeenCalledTimes(1);
    expect('availableQuantity' in (putSpy.mock.calls[0][1] as Record<string, unknown>)).toBe(false);
  });

  it('renders global empty state cleanly when backend returns 0 inventory records', async () => {
    const { fixture } = setup([]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('No Inventory Records Found');
  });

  it('restores persisted unresolved warning after reload and requires explicit checkbox acknowledgment to clear', async () => {
    sessionStorage.setItem(
      ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        entries: [
          {
            version: 1,
            userId: 1,
            productId: 1,
            requestedQuantity: 5,
            state: 'ambiguous',
            updatedAtEpochMs: Date.now() - 1000,
          },
        ],
      }),
    );

    const { fixture } = setup();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent ?? '';
    expect(text).toContain('Pending Verification: +5 Units');
    expect(text).toContain('Current observed stock: 20 available');

    const clearBtn = Array.from(
      fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>,
    ).find((b) => b.textContent?.includes('Acknowledge & Clear Warning'));
    expect(clearBtn).toBeTruthy();
    expect(clearBtn!.disabled).toBe(true);

    const ackCheckbox = fixture.nativeElement.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(ackCheckbox).toBeTruthy();
    ackCheckbox.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(clearBtn!.disabled).toBe(false);
    clearBtn!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Pending Verification: +5 Units');
    expect(sessionStorage.getItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY)).toBeNull();
  });
});
