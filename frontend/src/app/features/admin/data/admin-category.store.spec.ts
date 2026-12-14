import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CategoryDto } from '../../catalog/data/category.model';
import { CategoryStore } from '../../catalog/data/category.store';
import { AdminCategoryStore } from './admin-category.store';

describe('AdminCategoryStore', () => {
  const sampleCategories: CategoryDto[] = [
    {
      id: 1,
      name: 'Electronics',
      description: 'Audio & computing',
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 2,
      name: 'Home & Kitchen',
      description: null,
      status: 'ACTIVE',
      createdAt: '2026-01-02T00:00:00Z',
    },
  ];

  function makeApiError(status: number, errorCode: string | null, message: string, isNetworkError = false): ApiError {
    return new ApiError({
      kind: status === 409 ? 'CONFLICT' : status === 400 ? 'VALIDATION' : status === 403 ? 'FORBIDDEN' : 'SERVER',
      status,
      errorCode,
      message,
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/categories',
      isNetworkError,
    });
  }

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

    const getSpy =
      overrides?.get ??
      vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCategories, timestamp: '' }));
    const postSpy = overrides?.post ?? vi.fn();
    const putSpy = overrides?.put ?? vi.fn();
    const deleteSpy = overrides?.delete ?? vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminCategoryStore,
        { provide: ApiClient, useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy } },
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
      store: TestBed.inject(AdminCategoryStore),
      storefrontCategoryStore: TestBed.inject(CategoryStore),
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

  it('loads categories without product calls, locks duplicate submits, syncs storefront store, and handles DUPLICATE_CATEGORY / CATEGORY_IN_USE', () => {
    const pendingPost$ = new Subject<unknown>();
    let categoriesData = [...sampleCategories];

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/categories/1') {
        return of({ success: true, message: 'OK', data: sampleCategories[0], timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: categoriesData, timestamp: '' });
    });
    const postSpy = vi.fn().mockReturnValueOnce(pendingPost$.asObservable());
    const deleteSpy = vi
      .fn()
      .mockReturnValueOnce(
        throwError(() =>
          makeApiError(400, 'CATEGORY_IN_USE', 'Cannot deactivate category while active products still reference it'),
        ),
      );

    const { store, storefrontCategoryStore } = setup({ get: getSpy, post: postSpy, delete: deleteSpy });
    store.loadCategories();
    expect(store.listStatus()).toBe('loaded');
    expect(store.categories().length).toBe(2);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith('/categories');

    // Synchronous duplicate-submit lock + storefront sync on create completion
    expect(store.createCategory({ name: 'Lighting', description: 'Desk lamps' })).toBe(true);
    expect(store.createCategory({ name: 'Lighting', description: 'Desk lamps' })).toBe(false);
    expect(postSpy).toHaveBeenCalledTimes(1);

    const createdCat: CategoryDto = {
      id: 9,
      name: 'Lighting',
      description: 'Desk lamps',
      status: 'ACTIVE',
      createdAt: '2026-12-14T00:00:00Z',
    };
    categoriesData = [...sampleCategories, createdCat];
    pendingPost$.next({ success: true, message: 'OK', data: createdCat, timestamp: '' });

    expect(store.isMutating()).toBe(false);
    expect(storefrontCategoryStore.activeCategories().map((c) => c.name)).toContain('Lighting');

    // 409 DUPLICATE_CATEGORY sets field error on `name`
    postSpy.mockReturnValueOnce(
      throwError(() => makeApiError(409, 'DUPLICATE_CATEGORY', 'Category with this name already exists')),
    );
    store.createCategory({ name: 'Electronics' });
    expect(store.fieldErrors()?.['name']).toContain('already exists');

    // 400 CATEGORY_IN_USE sets dedicated in-use alert state
    store.deactivateCategory(sampleCategories[0]);
    expect(store.inUseError()).toContain('Reassign or deactivate active products');
  });

  it('prevents stale updates on INACTIVE categories, detects best-effort snapshot conflicts, preserves omitted description, and aborts PUT on session switch', () => {
    let cat1 = { ...sampleCategories[0] };
    const precheck$ = new Subject<unknown>();
    let deferPrecheck = false;

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/categories/1') {
        return deferPrecheck ? precheck$.asObservable() : of({ success: true, message: 'OK', data: cat1, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: sampleCategories, timestamp: '' });
    });
    const putSpy = vi
      .fn()
      .mockReturnValue(of({ success: true, message: 'OK', data: { ...cat1, name: 'Pro Audio' }, timestamp: '' }));

    const { store, epochSig } = setup({ get: getSpy, put: putSpy });

    // Best-effort snapshot conflict aborts PUT
    cat1 = { ...sampleCategories[0], name: 'Server Renamed Audio' };
    store.updateCategory(1, { name: 'My Edit' }, sampleCategories[0]);
    expect(putSpy).not.toHaveBeenCalled();
    expect(store.conflictState()?.message).toContain('not atomic locking');

    // INACTIVE status aborts PUT without sending status or reactivating
    store.clearMutationFeedback();
    cat1 = { ...sampleCategories[0], status: 'INACTIVE' };
    store.updateCategory(1, { name: 'Attempt Reactivate' }, sampleCategories[0]);
    expect(putSpy).not.toHaveBeenCalled();
    expect(store.conflictState()?.latestCategory.status).toBe('INACTIVE');

    // Omitted optional description is preserved as undefined rather than overwritten with ''
    store.clearMutationFeedback();
    cat1 = { ...sampleCategories[0] };
    store.updateCategory(1, { name: 'Pro Audio' }, sampleCategories[0]);
    expect(putSpy).toHaveBeenCalledWith('/categories/1', { name: 'Pro Audio' });

    // Session switch between precheck GET and PUT aborts PUT cleanly
    putSpy.mockClear();
    deferPrecheck = true;
    store.updateCategory(1, { name: 'Race Update' }, sampleCategories[0]);
    epochSig.set(2);
    precheck$.next({ success: true, message: 'OK', data: cat1, timestamp: '' });
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('reconciles ambiguous 0/408/5xx create, update, and deactivate outcomes strictly without false confirmation or blind retry', () => {
    let activeList: CategoryDto[] = [
      { ...sampleCategories[0], name: 'Electronics', description: 'Different existing desc' },
    ];
    let cat1: CategoryDto = { ...sampleCategories[0] };

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/categories/1') {
        return of({ success: true, message: 'OK', data: cat1, timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: activeList, timestamp: '' });
    });

    const postSpy = vi
      .fn()
      .mockReturnValue(throwError(() => makeApiError(500, 'INTERNAL_ERROR', 'Timeout', true)));
    const putSpy = vi
      .fn()
      .mockReturnValue(throwError(() => makeApiError(408, 'TIMEOUT', 'Request timed out', false)));
    const deleteSpy = vi
      .fn()
      .mockReturnValue(throwError(() => makeApiError(0, null, 'Network connection lost', true)));

    const { store } = setup({ get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy });
    store.openCreateDrawer();

    // 1. Name collision with different description => name-mismatch, never falsely confirmed
    store.createCategory({ name: 'Electronics', description: 'New intended desc' });
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('name-mismatch');
    expect(store.drawerMode()).toBe('create');
    expect(store.createCategory({ name: 'Electronics', description: 'New intended desc' })).toBe(false);

    // 2. Absent from ACTIVE-only list => remains unresolved (NOT proof of failure), blind retry stays blocked
    store.dismissAmbiguousOutcome();
    activeList = [];
    store.createCategory({ name: 'Outdoor Gear', description: 'Camping' });
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.reconciled).toBe(false);
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('unresolved');
    expect(store.ambiguousOutcome()?.allowRetry).toBe(false);
    expect(store.createCategory({ name: 'Outdoor Gear', description: 'Camping' })).toBe(false);

    // 3. Exact match confirms creation
    activeList = [
      { id: 12, name: 'Outdoor Gear', description: 'Camping', status: 'ACTIVE', createdAt: '' },
    ];
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');
    expect(store.drawerMode()).toBe('closed');

    // 4. Ambiguous PUT reconciles against authoritative fields (precheck GET matches baseline cleanly)
    store.dismissAmbiguousOutcome();
    cat1 = { ...sampleCategories[0] };
    store.updateCategory(1, { name: 'Electronics Renamed', description: 'Updated' }, sampleCategories[0]);
    expect(store.ambiguousOutcome()?.kind).toBe('update');
    cat1 = { ...sampleCategories[0], name: 'Electronics Renamed', description: 'Updated' };
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');

    // 5. Ambiguous DELETE checks GET /categories/{id} status === INACTIVE explicitly
    store.dismissAmbiguousOutcome();
    cat1 = { ...sampleCategories[0], status: 'ACTIVE' };
    store.deactivateCategory(sampleCategories[0]);
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('not-applied');

    cat1 = { ...sampleCategories[0], status: 'INACTIVE' };
    store.deactivateCategory(sampleCategories[0]);
    store.reconcileAmbiguousOutcome();
    expect(store.ambiguousOutcome()?.resolutionStatus).toBe('confirmed');
  });

  it('wipes category state on ADMIN switch, sessionEpoch change, stale reads, and 401/403 failure', () => {
    const pendingList$ = new Subject<unknown>();
    const getSpy = vi.fn().mockReturnValueOnce(pendingList$.asObservable());
    const { store, epochSig, userSig, validTokenSig } = setup({ get: getSpy });

    store.loadCategories();
    expect(store.isLoading()).toBe(true);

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
    pendingList$.next({ success: true, message: 'OK', data: sampleCategories, timestamp: '' });
    expect(store.categories()).toEqual([]);

    getSpy.mockReturnValueOnce(throwError(() => makeApiError(403, 'FORBIDDEN', 'Forbidden')));
    store.loadCategories();
    expect(store.listStatus()).toBe('unauthorized');
    expect(store.categories()).toEqual([]);
  });
});
