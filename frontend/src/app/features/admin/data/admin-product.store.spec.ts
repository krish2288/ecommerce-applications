import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { ProductDto } from '../../catalog/data/product.model';
import { AdminProductStore } from './admin-product.store';
import { createDefaultAdminProductQuery } from './admin-product.utils';

describe('AdminProductStore', () => {
  const sampleProduct: ProductDto = {
    id: 11,
    sku: 'BRV-OAK-11',
    name: 'Oslo Oak Desk',
    description: 'Solid oak writing desk',
    categoryId: 3,
    categoryName: 'Home & Kitchen',
    brand: 'NordicCraft',
    price: 499.0,
    discountPercentage: 10,
    finalPrice: 449.1,
    imageUrl: null,
    rating: 0,
    status: 'ACTIVE',
    createdAt: '2026-12-01T00:00:00Z',
  };

  function setup(overrides?: {
    get?: ReturnType<typeof vi.fn>;
    post?: ReturnType<typeof vi.fn>;
    put?: ReturnType<typeof vi.fn>;
    delete?: ReturnType<typeof vi.fn>;
  }) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    const validTokenSig = signal<string | null>('admin-jwt');

    const getSpy = overrides?.get ?? vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: { content: [sampleProduct], totalElements: 1, totalPages: 1, number: 0, size: 10, first: true, last: true, empty: false }, timestamp: '' }));
    const postSpy = overrides?.post ?? vi.fn();
    const putSpy = overrides?.put ?? vi.fn();
    const deleteSpy = overrides?.delete ?? vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminProductStore,
        {
          provide: ApiClient,
          useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy },
        },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
            getValidToken: () => validTokenSig(),
          },
        },
      ],
    });

    return {
      store: TestBed.inject(AdminProductStore),
      isAuthSig,
      epochSig,
      userSig,
      validTokenSig,
      getSpy,
      postSpy,
      putSpy,
      deleteSpy,
    };
  }

  it('routes keyword search, filtered queries, out-of-range page recovery, and duplicate create lock', () => {
    const pendingPost$ = new Subject<unknown>();
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products/search') {
        return of({
          success: true,
          message: 'OK',
          data: { content: [], totalElements: 15, totalPages: 2, number: 5, size: 10, first: false, last: true, empty: true },
          timestamp: '',
        });
      }
      return of({
        success: true,
        message: 'OK',
        data: { content: [sampleProduct], totalElements: 1, totalPages: 1, number: 0, size: 10, first: true, last: true, empty: false },
        timestamp: '',
      });
    });
    const postSpy = vi.fn().mockReturnValue(pendingPost$.asObservable());
    const { store } = setup({ get: getSpy, post: postSpy });

    store.loadProducts({ ...createDefaultAdminProductQuery(), q: 'Oslo', page: 5, size: 10 });
    expect(getSpy).toHaveBeenCalledWith('/products/search', {
      params: { keyword: 'Oslo', page: 5, size: 10 },
    });
    expect(store.outOfRangePage()).toBe(1);

    store.loadProducts({
      ...createDefaultAdminProductQuery(),
      categoryId: 3,
      brand: 'NordicCraft',
      minPrice: 100,
      maxPrice: 600,
      sortBy: 'price',
      sortDir: 'asc',
    });
    expect(getSpy).toHaveBeenCalledWith('/products/filter', {
      params: {
        categoryId: 3,
        brand: 'NordicCraft',
        minPrice: 100,
        maxPrice: 600,
        page: 0,
        size: 10,
        sortBy: 'price',
        sortDir: 'asc',
      },
    });

    const req = {
      sku: 'NEW-100',
      name: 'New Desk',
      description: null,
      categoryId: 3,
      brand: 'NordicCraft',
      price: 199,
      discountPercentage: 0,
      imageUrl: null,
    };
    expect(store.createProduct(req)).toBe(true);
    expect(store.createProduct(req)).toBe(false);
    expect(postSpy).toHaveBeenCalledTimes(1);
    pendingPost$.next({ success: true, message: 'OK', data: { ...sampleProduct, id: 99, sku: 'NEW-100' }, timestamp: '' });
    expect(store.isMutating()).toBe(false);
  });

  it('aborts PUT when server product changed externally, handles ambiguous create reconciliation, and maps DUPLICATE_SKU', () => {
    let productLookup = sampleProduct;
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products/11') {
        return of({ success: true, message: 'OK', data: productLookup, timestamp: '' });
      }
      if (endpoint === '/products/search') {
        return of({
          success: true,
          message: 'OK',
          data: {
            content: [
              {
                ...sampleProduct,
                id: 77,
                sku: 'AMB-77',
                name: 'Ambiguous Lamp',
                price: 49,
                discountPercentage: 0,
                finalPrice: 49,
                brand: null,
                description: null,
                imageUrl: null,
              },
            ],
            totalElements: 1,
            totalPages: 1,
            number: 0,
            size: 20,
            first: true,
            last: true,
            empty: false,
          },
          timestamp: '',
        });
      }
      return of({
        success: true,
        message: 'OK',
        data: { content: [sampleProduct], totalElements: 1, totalPages: 1, number: 0, size: 10, first: true, last: true, empty: false },
        timestamp: '',
      });
    });
    const putSpy = vi.fn();
    const postSpy = vi.fn().mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 503,
            errorCode: 'UNAVAILABLE',
            message: 'Gateway timeout',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/products',
            isNetworkError: true,
          }),
      ),
    );

    const { store } = setup({ get: getSpy, post: postSpy, put: putSpy });

    // Conflicting server update detected before PUT dispatch
    productLookup = { ...sampleProduct, price: 549.0 };
    store.updateProduct(11, { name: 'Updated Desk', price: 480 }, sampleProduct);
    expect(putSpy).not.toHaveBeenCalled();
    expect(store.conflictState()?.latestProduct.price).toBe(549.0);

    // Ambiguous network error prevents blind repeat and reconciles read-only via search
    store.clearMutationFeedback();
    store.createProduct({
      sku: 'AMB-77',
      name: 'Ambiguous Lamp',
      categoryId: 3,
      price: 49,
      discountPercentage: 0,
    });
    expect(store.ambiguousOutcome()?.reconciled).toBe(false);
    expect(
      store.createProduct({
        sku: 'AMB-77',
        name: 'Ambiguous Lamp',
        categoryId: 3,
        price: 49,
        discountPercentage: 0,
      }),
    ).toBe(false);

    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.reconciled).toBe(true);
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');
    expect(store.ambiguousOutcome()?.resolutionNote).toContain('AMB-77');

    // 409 DUPLICATE_SKU populates field error cleanly
    postSpy.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'CONFLICT',
            status: 409,
            errorCode: 'DUPLICATE_SKU',
            message: 'Product with SKU already exists',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/products',
            isNetworkError: false,
          }),
      ),
    );
    store.dismissAmbiguousOutcome();
    store.createProduct({
      sku: 'ELEC-001',
      name: 'Dup Desk',
      categoryId: 3,
      price: 49,
      discountPercentage: 0,
    });
    expect(store.fieldErrors()?.['sku']).toContain('SKU already exists');
  });

  it('wipes state on ADMIN switch, sessionEpoch change, stale response, and 401/403 failure', () => {
    const pendingList$ = new Subject<unknown>();
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products') {
        return pendingList$.asObservable();
      }
      return of({ success: true, message: 'OK', data: [sampleProduct], timestamp: '' });
    });

    const { store, epochSig, userSig, validTokenSig } = setup({ get: getSpy });
    store.loadProducts(createDefaultAdminProductQuery());
    expect(store.isLoading()).toBe(true);

    // Direct ADMIN-to-ADMIN switch mid-flight clears all state & rejects late response
    epochSig.set(2);
    userSig.set({
      userId: 2,
      email: 'admin2@brevik.test',
      firstName: 'Second',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    validTokenSig.set('admin-2-jwt');
    TestBed.flushEffects();

    expect(store.listStatus()).toBe('idle');
    expect(store.items()).toEqual([]);

    pendingList$.next({
      success: true,
      message: 'OK',
      data: { content: [sampleProduct], totalElements: 1, totalPages: 1, number: 0, size: 10, first: true, last: true, empty: false },
      timestamp: '',
    });
    expect(store.items()).toEqual([]);

    // 403 error on listing clears items and transitions to unauthorized
    getSpy.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'FORBIDDEN',
            status: 403,
            errorCode: 'FORBIDDEN',
            message: 'Forbidden',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/products',
            isNetworkError: false,
          }),
      ),
    );
    store.loadProducts(createDefaultAdminProductQuery());
    expect(store.listStatus()).toBe('unauthorized');
    expect(store.items()).toEqual([]);
  });

  it('rejects SKU-only create reconciliation mismatch, keeps empty bounded search unresolved, and handles HTTP 500/408/inactive/switch-before-PUT safety', () => {
    let searchContent: ProductDto[] = [
      { ...sampleProduct, id: 88, sku: 'DUP-88', name: 'Unrelated Existing Product', price: 999 },
    ];
    let latestContent: ProductDto[] = [];
    let product11: ProductDto = { ...sampleProduct };
    const productPrecheck$ = new Subject<{
      success: boolean;
      message: string;
      data: ProductDto;
      timestamp: string;
    }>();
    let deferPrecheck = false;

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products/11') {
        return deferPrecheck
          ? productPrecheck$.asObservable()
          : of({ success: true, message: 'OK', data: product11, timestamp: '' });
      }
      if (endpoint === '/products/search') {
        return of({
          success: true,
          message: 'OK',
          data: {
            content: searchContent,
            totalElements: searchContent.length,
            totalPages: 1,
            number: 0,
            size: 20,
            first: true,
            last: true,
            empty: searchContent.length === 0,
          },
          timestamp: '',
        });
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          content: latestContent,
          totalElements: latestContent.length,
          totalPages: 1,
          number: 0,
          size: 20,
          first: true,
          last: true,
          empty: latestContent.length === 0,
        },
        timestamp: '',
      });
    });

    const postSpy = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 500,
            errorCode: 'INTERNAL_ERROR',
            message: 'Internal error',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/products',
            isNetworkError: false,
          }),
      ),
    );
    const putSpy = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'API_FAILURE',
            status: 408,
            errorCode: 'REQUEST_TIMEOUT',
            message: 'Request timed out',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/products/11',
            isNetworkError: false,
          }),
      ),
    );
    const deleteSpy = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'SERVER',
            status: 500,
            errorCode: 'INTERNAL_ERROR',
            message: 'Deactivation timeout',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/products/11',
            isNetworkError: false,
          }),
      ),
    );

    const { store, epochSig } = setup({
      get: getSpy,
      post: postSpy,
      put: putSpy,
      delete: deleteSpy,
    });

    // 1. HTTP 500 create + matching SKU with different submitted fields => sku-mismatch, blocks blind repeat
    store.openCreateDrawer();
    store.createProduct({
      sku: 'DUP-88',
      name: 'My Submitted Chair',
      categoryId: 3,
      price: 120,
      discountPercentage: 0,
    });
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('unresolved');
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('sku-mismatch');
    expect(store.ambiguousOutcome()?.allowRetry).toBe(false);
    expect(store.drawerMode()).toBe('create');
    expect(
      store.createProduct({
        sku: 'DUP-88',
        name: 'My Submitted Chair',
        categoryId: 3,
        price: 120,
        discountPercentage: 0,
      }),
    ).toBe(false);

    // 2. Bounded search returns empty => remains unresolved (NOT proof creation failed) & blocks blind retry
    store.dismissAmbiguousOutcome();
    searchContent = [];
    latestContent = [];
    store.createProduct({
      sku: 'MISS-99',
      name: 'Bounded Miss Desk',
      categoryId: 3,
      price: 210,
      discountPercentage: 0,
    });
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.reconciled).toBe(false);
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('unresolved');
    expect(store.ambiguousOutcome()?.allowRetry).toBe(false);
    expect(
      store.createProduct({
        sku: 'MISS-99',
        name: 'Bounded Miss Desk',
        categoryId: 3,
        price: 210,
        discountPercentage: 0,
      }),
    ).toBe(false);

    // 3. HTTP 408 PUT triggers ambiguous update & reconciles against submitted fields
    store.dismissAmbiguousOutcome();
    store.updateProduct(11, { name: 'Renamed Desk', price: 450 }, sampleProduct);
    expect(store.ambiguousOutcome()?.kind).toBe('update');
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('unresolved');
    product11 = { ...sampleProduct, name: 'Renamed Desk', price: 450 };
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');

    // 4. Stale edit on INACTIVE product aborts PUT without ever sending status: 'ACTIVE'
    store.dismissAmbiguousOutcome();
    product11 = { ...sampleProduct, status: 'INACTIVE' };
    putSpy.mockClear();
    store.updateProduct(11, { name: 'Attempt Reactivate', price: 300 }, sampleProduct);
    expect(putSpy).not.toHaveBeenCalled();
    expect(store.conflictState()?.latestProduct.status).toBe('INACTIVE');

    // 5. Deactivate HTTP 500 reconciles against INACTIVE server state
    store.clearMutationFeedback();
    store.deactivateProduct(sampleProduct);
    expect(store.ambiguousOutcome()?.kind).toBe('deactivate');
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');

    // 6. Session switch between GET precheck and PUT dispatch aborts PUT
    store.clearMutationFeedback();
    deferPrecheck = true;
    product11 = { ...sampleProduct };
    putSpy.mockClear();
    store.updateProduct(11, { name: 'Race Update', price: 499 }, sampleProduct);
    epochSig.set(2);
    productPrecheck$.next({ success: true, message: 'OK', data: sampleProduct, timestamp: '' });
    expect(putSpy).not.toHaveBeenCalled();
  });
});
