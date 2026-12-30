import { inventoryPageFixture } from './admin-inventory-page.fixture';
import { createDefaultAdminInventoryQuery } from './admin-inventory.utils';
import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { MAX_JAVA_INVENTORY_INT } from '../../inventory/data/inventory-api.service';
import { InventoryDto } from '../../inventory/data/inventory.model';
import {
  ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY,
  AdminInventoryMutationRegistry,
} from './admin-inventory-mutation-registry.service';
import { AdminInventoryStore } from './admin-inventory.store';

function makeInv(overrides: Partial<InventoryDto> = {}): InventoryDto {
  return {
    id: 1,
    productId: 1,
    sku: 'ELEC-001',
    availableQuantity: 20,
    reservedQuantity: 5,
    reorderLevel: 10,
    warehouseLocation: 'Warehouse A',
    stockStatus: 'IN_STOCK',
    updatedAt: '2026-12-14T10:00:00',
    ...overrides,
  };
}

function makeApiError(status: number, errorCode = 'SERVER_ERROR', message = 'Error', isNetworkError = false): ApiError {
  return new ApiError({
    kind: status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : isNetworkError ? 'NETWORK' : 'SERVER',
    status,
    errorCode,
    message,
    fieldErrors: null,
    requestId: null,
    timestamp: null,
    path: '/inventory',
    isNetworkError,
  });
}

describe('AdminInventoryStore', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(storageOverride?: Partial<SafeStorage>) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    const tokenSig = signal<string | null>('admin-jwt');

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products') {
        return of({
          success: true,
          message: 'OK',
          data: {
            content: [
              { id: 1, sku: 'ELEC-001', name: 'Wireless Studio Headphones', status: 'ACTIVE', price: 199, discountPercentage: 0, finalPrice: 199, categoryId: 1, categoryName: 'Electronics', brand: 'BREVIK', description: null, imageUrl: null, rating: null, createdAt: '' },
              { id: 2, sku: 'ELEC-002', name: 'New Desk Lamp', status: 'ACTIVE', price: 79, discountPercentage: 0, finalPrice: 79, categoryId: 1, categoryName: 'Electronics', brand: 'BREVIK', description: null, imageUrl: null, rating: null, createdAt: '' },
            ],
            number: 0,
            size: 100,
            totalElements: 2,
            totalPages: 1,
            first: true,
            last: true,
            empty: false,
          },
          timestamp: '',
        });
      }
      if (endpoint === '/inventory/1') {
        return of({ success: true, message: 'OK', data: makeInv(), timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: null, timestamp: '' });
    });

    const pageSpy = vi.fn().mockImplementation((body: { catalogIds: number[] }) =>
      of({ data: inventoryPageFixture([makeInv()], { provisionedIds: body.catalogIds.filter((id) => id === 1) }) }),
    );
    const namesSpy = vi.fn().mockReturnValue(of({ data: { matches: [], tooMany: false } }));
    const postSpy = vi.fn();
    const putSpy = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminInventoryStore,
        AdminInventoryMutationRegistry,
        ...(storageOverride
          ? [
              {
                provide: SafeStorage,
                useValue: {
                  getItem: (k: string) => sessionStorage.getItem(k),
                  setItem: (k: string, v: string) => {
                    sessionStorage.setItem(k, v);
                    return true;
                  },
                  removeItem: (k: string) => {
                    sessionStorage.removeItem(k);
                    return true;
                  },
                  ...storageOverride,
                },
              },
            ]
          : []),
        {
          provide: ApiClient,
          useValue: {
            get: getSpy,
            post: (endpoint: string, body: unknown) =>
              endpoint === '/inventory/paged' ? pageSpy(body) :
              endpoint === '/products/name-matches' ? namesSpy(body) : postSpy(endpoint, body),
            put: putSpy,
            delete: vi.fn(),
          },
        },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
            getValidToken: () => tokenSig(),
          },
        },
      ],
    });

    return {
      store: TestBed.inject(AdminInventoryStore),
      registry: TestBed.inject(AdminInventoryMutationRegistry),
      getSpy,
      pageSpy,
      namesSpy,
      postSpy,
      putSpy,
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('keeps global totals and off-page provisioning while filtering a second page on the server', () => {
    const { store, pageSpy, getSpy, namesSpy } = setup();
    store.loadInventoryAndCatalog();
    expect(namesSpy).not.toHaveBeenCalled();
    namesSpy.mockReturnValueOnce(of({ data: { matches: [{ id: 2, name: 'New Desk Lamp' }], tooMany: false } }));
    const query = { ...createDefaultAdminInventoryQuery(), page: 1, q: 'lamp', warehouse: 'North',
      status: 'LOW_STOCK' as const, sortBy: 'reservedQuantity' as const, sortDir: 'desc' as const };
    const last = makeInv({ productId: 2, sku: 'LAMP', stockStatus: 'LOW_STOCK', availableQuantity: 2 });
    const global = { totalRecords: 90, inStockCount: 50, lowStockCount: 30, outOfStockCount: 10,
      totalAvailableUnits: 620, totalReservedUnits: 55 };
    pageSpy.mockReturnValueOnce(of({ data: inventoryPageFixture([last], {
      number: 1, totalPages: 2, totalElements: 11, totals: global,
      warehouses: ['South', 'North'], provisionedIds: [1, 2],
    }) }));
    store.loadInventoryAndCatalog(false, query);
    expect(pageSpy).toHaveBeenLastCalledWith({ page: 1, size: 10, search: 'lamp', warehouse: 'North',
      status: 'LOW_STOCK', sortBy: 'reservedQuantity', sortDir: 'desc', catalogIds: [1, 2], nameMatches: [2] });
    expect(store.view().pagedRows.map((r) => r.inventory.productId)).toEqual([2]);
    expect(store.view().totalFiltered).toBe(11);
    expect(store.summary()).toMatchObject({ ...global, unprovisionedCount: 0 });
    expect(store.unprovisionedCatalogProducts()).toEqual([]);
    expect(store.distinctWarehouses()).toEqual(['North', 'South']);
    expect(getSpy.mock.calls.filter(([url]) => url === '/products')).toHaveLength(1);
    expect(getSpy.mock.calls.some(([url]) => url === '/inventory')).toBe(false);
  });

  it('finds a name after the preview and keeps its stock separate from provisioning candidates', () => {
    const { store, getSpy, pageSpy, namesSpy } = setup();
    getSpy.mockImplementation((_url: string, { params }: { params: { page: number } }) => {
      const content = Array.from({ length: 100 }, (_, i) => ({
        id: params.page * 100 + i + 1, name: 'Preview product', status: 'ACTIVE',
      }));
      return of({ data: { content, totalElements: 10000, totalPages: 100, size: 100, number: params.page } });
    });
    const target = makeInv({ productId: 9012, sku: 'BEYOND-9012' });
    namesSpy.mockReturnValueOnce(of({ data: { matches: [{ id: 9012, name: 'Travel Lamp' }], tooMany: false } }));
    pageSpy.mockReturnValueOnce(of({ data: inventoryPageFixture([target], { provisionedIds: [] }) }));
    store.loadInventoryAndCatalog(false, { ...createDefaultAdminInventoryQuery(), q: 'lamp' });

    expect(getSpy).toHaveBeenCalledTimes(5);
    expect(namesSpy).toHaveBeenCalledWith({ keyword: 'lamp' });
    expect(pageSpy.mock.calls[0][0].catalogIds).toHaveLength(500);
    expect(pageSpy.mock.calls[0][0].nameMatches).toEqual([9012]);
    expect(store.rows()[0].product?.name).toBe('Travel Lamp');
    expect(store.nameSearchWarning()).toBeNull();
    expect(store.summary().unprovisionedCount).toBeNull();
    expect(store.unprovisionedCatalogProducts().some((p) => p.id === 9012)).toBe(false);
    getSpy.mockReturnValueOnce(of({ data: target }));
    store.openAdjustDrawer(9012);
    expect(store.adjustTargetProduct()?.name).toBe('Travel Lamp');
  });

  it('warns about broad, failed or malformed lookups without losing direct stock matches', () => {
    const { store, namesSpy, pageSpy } = setup();
    const query = { ...createDefaultAdminInventoryQuery(), q: 'ELEC' };
    namesSpy.mockReturnValueOnce(of({ data: { matches: [], tooMany: true } }))
      .mockReturnValueOnce(throwError(() => makeApiError(503)))
      .mockReturnValueOnce(of({ data: { matches: [{ id: -1, name: 'bad' }], tooMany: false } }));
    for (const warning of ['More than 500', 'unavailable', 'unavailable']) {
      store.loadInventoryAndCatalog(false, query);
      expect(store.nameSearchWarning()).toContain(warning);
      expect(store.rows()[0].inventory.sku).toBe('ELEC-001');
      expect(pageSpy).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'ELEC', nameMatches: [] }));
    }
    store.loadInventoryAndCatalog(false, createDefaultAdminInventoryQuery());
    expect(store.nameSearchWarning()).toBeNull();
  });

  it('cancels outdated name queries and stops all stock reads on authorization failure', () => {
    const { store, namesSpy, pageSpy } = setup();
    const slow = new Subject<unknown>();
    const query = { ...createDefaultAdminInventoryQuery(), q: 'lamp' };
    namesSpy.mockReturnValueOnce(slow);
    store.loadInventoryAndCatalog(false, query);
    store.loadInventoryAndCatalog(false, createDefaultAdminInventoryQuery());
    expect(slow.observed).toBe(false);
    expect(pageSpy).toHaveBeenCalledTimes(1);
    namesSpy.mockReturnValueOnce(throwError(() => makeApiError(403)));
    store.loadInventoryAndCatalog(false, query);
    expect(store.listStatus()).toBe('unauthorized');
    expect(store.rows()).toEqual([]);
    expect(pageSpy).toHaveBeenCalledTimes(1);
  });

  it('cancels stale page reads and does not append products from another page on eligibility checks', () => {
    const { store, pageSpy, getSpy } = setup();
    const slow = new Subject<unknown>();
    pageSpy.mockReturnValueOnce(slow);
    store.loadInventoryAndCatalog();
    store.loadInventoryAndCatalog(false, createDefaultAdminInventoryQuery());
    slow.next({ data: inventoryPageFixture([]) });
    expect(store.inventoryRecords().length).toBe(1);
    getSpy.mockReturnValueOnce(of({ data: makeInv({ productId: 2, sku: 'SKU-2' }) }));
    store.checkProvisionEligibility(2);
    expect(store.provisionEligibility()?.kind).toBe('already-provisioned');
    expect(store.inventoryRecords().map((row) => row.productId)).toEqual([1]);
    expect(store.unprovisionedCatalogProducts()).toEqual([]);
  });

  it('checks the whole provisioning search batch even outside the loaded catalog', () => {
    const { store, getSpy, postSpy } = setup();
    store.loadInventoryAndCatalog();
    getSpy.mockReturnValueOnce(of({ data: { content: [{ id: 601 }, { id: 602 }] } }));
    postSpy.mockReturnValueOnce(of({ data: [601] }));
    store.searchCatalogProductsForProvisioning('new');
    expect(postSpy).toHaveBeenCalledWith('/inventory/provisioned', { productIds: [601, 602] });
    expect(store.catalogSearchResults().map((p) => p.id)).toEqual([602]);
  });

  it('opens a pending stock record outside this page without replacing the page', () => {
    const { store, getSpy } = setup();
    store.loadInventoryAndCatalog();
    getSpy.mockReturnValueOnce(of({ data: makeInv({ productId: 99, sku: 'REMOTE' }) }));
    store.openAdjustDrawer(99);
    expect(store.adjustTargetInventory()?.productId).toBe(99);
    expect(store.inventoryRecords().map((row) => row.productId)).toEqual([1]);
  });

  it('retains filters and page when refreshing stock after an update', () => {
    const { store, pageSpy, postSpy } = setup();
    const last = makeInv();
    const second = inventoryPageFixture([last], {
      number: 1, totalPages: 2, totalElements: 11,
      totals: { totalRecords: 11, inStockCount: 11, lowStockCount: 0, outOfStockCount: 0,
        totalAvailableUnits: 240, totalReservedUnits: 55 },
    });
    pageSpy.mockReturnValue(of({ data: second }));
    store.loadInventoryAndCatalog(false, { ...createDefaultAdminInventoryQuery(), page: 1, q: 'ELEC' });
    const added = makeInv({ availableQuantity: 30 });
    postSpy.mockReturnValueOnce(of({ data: added }));
    pageSpy.mockReturnValueOnce(of({ data: {
      ...second, content: [added], totals: { ...second.totals, totalAvailableUnits: 250 },
    } }));
    expect(store.addStock(1, 10, last)).toBe(true);
    expect(pageSpy).toHaveBeenCalledTimes(2);
    expect(pageSpy).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'ELEC', page: 1 }));
    expect(store.summary().totalAvailableUnits).toBe(250);
    expect(store.inventoryRecords()[0].availableQuantity).toBe(30);
  });

  it('rejects guest/CUSTOMER sessions and wipes state immediately on admin-switch or epoch change', () => {
    const { store, getSpy, userSig, epochSig, isAuthSig } = setup();
    store.loadInventoryAndCatalog();
    expect(store.inventoryRecords()).toHaveLength(1);

    // Product enrichment stays batched across the page.
    expect(getSpy.mock.calls.filter((c) => String(c[0]).startsWith('/products/'))).toHaveLength(0);

    // Admin-to-admin session switch wipes state immediately
    userSig.set({
      userId: 99,
      email: 'second-admin@brevik.test',
      firstName: 'Two',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    epochSig.set(2);
    TestBed.flushEffects();
    expect(store.inventoryRecords()).toHaveLength(0);

    // CUSTOMER never triggers inventory calls
    userSig.set({
      userId: 10,
      email: 'cust@brevik.test',
      firstName: 'Cust',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();
    getSpy.mockClear();
    store.loadInventoryAndCatalog();
    expect(getSpy).not.toHaveBeenCalled();
    expect(store.listStatus()).toBe('unauthorized');

    isAuthSig.set(false);
    TestBed.flushEffects();
    expect(store.inventoryRecords()).toHaveLength(0);
  });

  it('keeps inventory operational when catalog fails and distinguishes 404 absence vs 503 outage in provisioning eligibility', () => {
    const { store, getSpy } = setup();
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/products') {
        return throwError(() => makeApiError(503, 'UNAVAILABLE', 'Catalog down'));
      }
      if (endpoint === '/inventory/2') {
        return throwError(() => makeApiError(404, 'RESOURCE_NOT_FOUND', 'Not found'));
      }
      if (endpoint === '/inventory/3') {
        return throwError(() => makeApiError(503, 'UNAVAILABLE', 'Inventory lookup timeout'));
      }
      if (endpoint === '/inventory/4') {
        return of({
          success: true,
          message: 'OK',
          data: makeInv({ productId: 4, sku: 'SKU-4', availableQuantity: 0, stockStatus: 'OUT_OF_STOCK' }),
          timestamp: '',
        });
      }
      return of({ success: true, message: 'OK', data: makeInv(), timestamp: '' });
    });

    store.loadInventoryAndCatalog();
    expect(store.listStatus()).toBe('loaded');
    expect(store.catalogStatus()).toBe('error');
    expect(store.rows()[0].enrichmentStatus).toBe('catalog-error');

    store.checkProvisionEligibility(2);
    expect(store.provisionEligibility()?.kind).toBe('eligible-absent');

    // Never treat 503 failure as absent!
    store.checkProvisionEligibility(3);
    expect(store.provisionEligibility()?.kind).toBe('verification-error');

    // Existing 0-stock inventory is not eligible for duplicate provisioning
    store.checkProvisionEligibility(4);
    expect(store.provisionEligibility()?.kind).toBe('already-provisioned');
  });

  it('prevents blind add-stock retry on ambiguous network failures and does not mark increased stock as confirmed', () => {
    const { store, registry, postSpy, getSpy } = setup();
    store.loadInventoryAndCatalog();

    postSpy.mockReturnValue(throwError(() => makeApiError(0, 'NETWORK', 'Connection dropped', true)));
    let refreshedInv = makeInv({ availableQuantity: 30 });
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/1') {
        return of({ success: true, message: 'OK', data: refreshedInv, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: null, timestamp: '' });
    });

    const baseline = makeInv({ availableQuantity: 20 });
    const dispatched = store.addStock(1, 10, baseline);
    expect(dispatched).toBe(true);
    expect(postSpy).toHaveBeenCalledTimes(1);

    // Even though GET returned availableQuantity=30, outcome remains uncertain ('uncertain-refreshed')
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('uncertain-refreshed');
    expect(registry.getUnresolvedAddStock(1)).not.toBeNull();

    // Blind repeat without explicit acknowledgement is blocked
    const secondTry = store.addStock(1, 10, refreshedInv, false);
    expect(secondTry).toBe(false);
    expect(postSpy).toHaveBeenCalledTimes(1);

    // Dismissing transient outcome NEVER silently clears unresolved add-stock marker
    store.dismissAmbiguousOutcome();
    expect(registry.getUnresolvedAddStock(1)).not.toBeNull();
    expect(store.addStock(1, 10, refreshedInv, false)).toBe(false);

    // Unrelated product remains unblocked
    postSpy.mockReturnValueOnce(
      of({
        success: true,
        message: 'Added',
        data: makeInv({ productId: 2, sku: 'ELEC-002', availableQuantity: 15 }),
        timestamp: '',
      }),
    );
    expect(store.addStock(2, 5, makeInv({ productId: 2, sku: 'ELEC-002', availableQuantity: 10 }))).toBe(
      true,
    );
    expect(postSpy).toHaveBeenCalledTimes(2);

    // Explicit acknowledgement unlocks replenishment cleanly
    expect(store.acknowledgeUnresolvedAddStock(1, false)).toBe(false);
    expect(store.acknowledgeUnresolvedAddStock(1, true)).toBe(true);
    expect(registry.getUnresolvedAddStock(1)).toBeNull();
  });

  it('blocks add-stock client-side on combined physical capacity overflow and when write-ahead storage fails', () => {
    const setItemFail = vi.fn().mockReturnValue(false);
    const failStorageEnv = setup({ setItem: setItemFail });
    failStorageEnv.store.loadInventoryAndCatalog();

    // Fails closed if sessionStorage cannot persist write-ahead entry
    const sentWhenStorageUnavailable = failStorageEnv.store.addStock(
      1,
      5,
      makeInv({ availableQuantity: 20, reservedQuantity: 5 }),
    );
    expect(sentWhenStorageUnavailable).toBe(false);
    expect(failStorageEnv.postSpy).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    sessionStorage.clear();

    // Physical stock overflow with reserved stock rejected before dispatch
    const capEnv = setup();
    capEnv.store.loadInventoryAndCatalog();
    const sentWhenOverflow = capEnv.store.addStock(
      1,
      1,
      makeInv({ availableQuantity: MAX_JAVA_INVENTORY_INT - 10, reservedQuantity: 10 }),
    );
    expect(sentWhenOverflow).toBe(false);
    expect(capEnv.postSpy).not.toHaveBeenCalled();
    expect(capEnv.store.mutationError()).toContain('2,147,483,647');
  });

  it('preserves unresolved warning across reload when verification GET fails, and keeps warning active after read-only recovery refresh', () => {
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
            updatedAtEpochMs: Date.now() - 2000,
          },
        ],
      }),
    );

    const { store, registry, getSpy, pageSpy } = setup();
    pageSpy.mockReturnValueOnce(throwError(() => makeApiError(503)));
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/1') {
        return throwError(() => makeApiError(503, 'UNAVAILABLE', 'Inventory down'));
      }
      return of({ success: true, message: 'OK', data: null, timestamp: '' });
    });

    store.loadInventoryAndCatalog();
    const failedRec = registry.getUnresolvedAddStock(1);
    expect(failedRec).not.toBeNull();
    expect(failedRec?.verificationStatus).toBe('verification-failed');
    expect(store.addStock(1, 5, makeInv(), false)).toBe(false);

    // Restore reads and refresh -> read-only GET updates observed balance to 25, stays unresolved until acknowledged
    const refreshed25 = makeInv({ availableQuantity: 25, reservedQuantity: 0 });
    pageSpy.mockReturnValueOnce(of({ data: inventoryPageFixture([refreshed25], { provisionedIds: [] }) }));
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/1') {
        return of({ success: true, message: 'OK', data: refreshed25, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: null, timestamp: '' });
    });

    store.loadInventoryAndCatalog(true);
    const verifiedRec = registry.getUnresolvedAddStock(1);
    expect(verifiedRec).not.toBeNull();
    expect(verifiedRec?.state).toBe('uncertain-refreshed');
    expect(verifiedRec?.observedAvailable).toBe(25);
    expect(store.addStock(1, 5, refreshed25, false)).toBe(false);
  });

  it('omits availableQuantity when saving reorder threshold and warehouse, and checks snapshot drift', () => {
    const { store, putSpy, getSpy } = setup();
    store.loadInventoryAndCatalog();

    const latestFromServer = makeInv({ reorderLevel: 12, warehouseLocation: 'Warehouse B', availableQuantity: 17 });
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/1') {
        return of({ success: true, message: 'OK', data: latestFromServer, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: [latestFromServer], timestamp: '' });
    });

    // Baseline had reorderLevel=10 / available=20 -> best-effort precheck pauses for conflict review
    const baseline = makeInv({ reorderLevel: 10, availableQuantity: 20 });
    store.updateThresholdAndLocation(1, { reorderLevel: 15, warehouseLocation: 'WH-NEW' }, baseline);
    expect(store.thresholdConflict()).not.toBeNull();
    expect(putSpy).not.toHaveBeenCalled();

    // Adopting latest and submitting sends ONLY reorderLevel and warehouseLocation (zero availableQuantity overwrite)
    store.adoptThresholdConflictLatest(latestFromServer);
    putSpy.mockReturnValue(
      of({
        success: true,
        message: 'OK',
        data: makeInv({ ...latestFromServer, reorderLevel: 15, warehouseLocation: 'WH-NEW' }),
        timestamp: '',
      }),
    );
    store.updateThresholdAndLocation(1, { reorderLevel: 15, warehouseLocation: 'WH-NEW' }, latestFromServer);
    expect(putSpy).toHaveBeenCalledTimes(1);
    const body = putSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(body).toEqual({ reorderLevel: 15, warehouseLocation: 'WH-NEW' });
    expect('availableQuantity' in body).toBe(false);
  });

  it('reconciles ambiguous inventory provisioning cleanly via GET /api/inventory/{productId}', () => {
    const { store, postSpy, getSpy } = setup();
    store.loadInventoryAndCatalog();

    postSpy.mockReturnValue(throwError(() => makeApiError(500, 'INTERNAL_ERROR', 'Gateway timeout')));
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/inventory/2') {
        return of({
          success: true,
          message: 'OK',
          data: makeInv({ id: 22, productId: 2, sku: 'ELEC-002', availableQuantity: 15, reorderLevel: 5, stockStatus: 'IN_STOCK' }),
          timestamp: '',
        });
      }
      return of({ success: true, message: 'OK', data: null, timestamp: '' });
    });

    store.provisionInventory({
      productId: 2,
      sku: 'ELEC-002',
      availableQuantity: 15,
      reorderLevel: 5,
      warehouseLocation: 'Warehouse C',
    });

    expect(store.ambiguousOutcome()?.operation).toBe('provision');
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');
    expect(store.ambiguousOutcome()?.allowRetry).toBe(false);
  });
});
