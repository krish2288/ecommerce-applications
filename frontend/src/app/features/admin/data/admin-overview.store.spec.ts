import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { AdminOverviewStore } from './admin-overview.store';

describe('AdminOverviewStore', () => {
  function setup(getSpy = vi.fn()) {
    const isAuthSig = signal(false);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>(null);
    const validTokenSig = signal<string | null>(null);

    const mockAuthStore = {
      isAuthenticated: computed(() => isAuthSig()),
      isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
      sessionEpoch: epochSig.asReadonly(),
      user: userSig.asReadonly(),
      getValidToken: () => validTokenSig(),
    };

    const writeSpy = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminOverviewStore,
        {
          provide: ApiClient,
          useValue: {
            get: getSpy,
            post: writeSpy,
            put: writeSpy,
            patch: writeSpy,
            delete: writeSpy,
          },
        },
        { provide: AuthStore, useValue: mockAuthStore },
      ],
    });

    return {
      store: TestBed.inject(AdminOverviewStore),
      isAuthSig,
      epochSig,
      userSig,
      validTokenSig,
      getSpy,
      writeSpy,
    };
  }

  function makeApiError(status: number, message: string): ApiError {
    return new ApiError({
      kind: status === 403 ? 'FORBIDDEN' : 'SERVER',
      status,
      errorCode: status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE',
      message,
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/orders/stats',
      isNetworkError: false,
    });
  }

  it('never issues admin API calls for unauthorized sessions', () => {
    const { store, getSpy, isAuthSig, userSig, validTokenSig } = setup();
    store.loadOverview();
    expect(getSpy).not.toHaveBeenCalled();
    expect(store.orders().status).toBe('unauthorized');

    isAuthSig.set(true);
    userSig.set({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });
    validTokenSig.set('customer-jwt');
    store.loadOverview();
    expect(getSpy).not.toHaveBeenCalled();
    expect(store.payments().status).toBe('unauthorized');
  });

  it('loads independent slots, handles partial failure and stale refresh without fabricating zeros', () => {
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      switch (endpoint) {
        case '/products':
          return of({
            success: true,
            message: 'OK',
            data: { content: [], number: 0, size: 1, totalElements: 24, totalPages: 24, first: true, last: false, empty: false },
            timestamp: '',
          });
        case '/categories':
          return of({
            success: true,
            message: 'OK',
            data: [{ id: 1, name: 'Audio', description: null, status: 'ACTIVE', createdAt: '' }],
            timestamp: '',
          });
        case '/orders/stats':
          return throwError(() => makeApiError(503, 'Order Service temporarily unavailable'));
        case '/inventory/paged':
          return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 5, totalElements: 0, totalPages: 0 }, timestamp: '' });
        case '/payments/stats':
          return of({
            success: true,
            message: 'OK',
            data: { totalPayments: 5, successfulPayments: 4, failedPayments: 1, pendingPayments: 0, refundedPayments: 0 },
            timestamp: '',
          });
        default:
          return of({
            success: true,
            message: 'OK',
            data: { content: [], number: 0, size: 1, totalElements: 0, totalPages: 0, first: true, last: true, empty: true },
            timestamp: '',
          });
      }
    });

    const { store, isAuthSig, userSig, validTokenSig, writeSpy } = setup(getSpy);
    isAuthSig.set(true);
    userSig.set({
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    validTokenSig.set('admin-jwt');
    TestBed.flushEffects();

    store.loadOverview();

    expect(writeSpy).not.toHaveBeenCalled();
    expect(store.products().data?.activeProductsCount).toBe(24);
    expect(store.categories().data?.activeCategoriesCount).toBe(1);
    expect(store.inventory().status).toBe('loaded');
    expect(store.inventory().data?.lowStockCount).toBe(0);
    expect(store.orders().status).toBe('unavailable');
    expect(store.orders().data).toBeNull();
    expect(store.hasPartialDegradation()).toBe(true);
    expect(store.allDomainsVerified()).toBe(false);
    expect(store.loadedDomainCount()).toBe(5);
    expect(store.lastFullRefreshAt()).toBeNull();
    expect(store.lastRefreshAttemptAt()).toBeTruthy();

    // Refresh where payments fails 503 (must mark stale & keep prior count) & categories returns malformed shape
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/payments/stats') {
        return throwError(() => makeApiError(503, 'Payment Service busy'));
      }
      if (endpoint === '/categories') {
        return of({ success: true, message: 'OK', data: { bad: true }, timestamp: '' });
      }
      if (endpoint === '/orders/stats') {
        return of({
          success: true,
          message: 'OK',
          data: { totalOrders: 3, pendingOrders: 1, confirmedOrders: 2, processingOrders: 0, shippedOrders: 0, deliveredOrders: 0, cancelledOrders: 0, failedOrders: 0 },
          timestamp: '',
        });
      }
      if (endpoint === '/products') {
        return of({
          success: true,
          message: 'OK',
          data: { content: [], number: 0, size: 1, totalElements: 24, totalPages: 24, first: true, last: false, empty: false },
          timestamp: '',
        });
      }
      if (endpoint === '/inventory/paged') {
        return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 5, totalElements: 0, totalPages: 0 }, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: { content: [], number: 0, size: 1, totalElements: 0, totalPages: 0, first: true, last: true, empty: true },
        timestamp: '',
      });
    });

    store.loadOverview();
    expect(store.payments().status).toBe('stale');
    expect(store.payments().data?.successfulPayments).toBe(4);
    expect(store.categories().status).toBe('malformed');
    expect(store.categories().data).toBeNull();
    expect(store.orders().status).toBe('loaded');
    expect(store.orders().data?.totalOrders).toBe(3);
  });

  it('suppresses duplicate concurrent refreshes, rejects late responses on epoch change, and wipes on logout', () => {
    const pendingOrders$ = new Subject<unknown>();
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/orders/stats') {
        return pendingOrders$.asObservable();
      }
      return throwError(() => makeApiError(503, 'Offline'));
    });

    const { store, isAuthSig, epochSig, userSig, validTokenSig } = setup(getSpy);
    isAuthSig.set(true);
    userSig.set({
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    validTokenSig.set('admin-jwt');
    TestBed.flushEffects();

    store.loadOverview();
    expect(store.isRefreshing()).toBe(true);
    const callCountAfterFirst = getSpy.mock.calls.length;

    // Duplicate refresh suppressed while orders request is pending
    store.loadOverview();
    expect(getSpy.mock.calls.length).toBe(callCountAfterFirst);

    // Session switch / logout wipes immediately and ignores stale late emission
    epochSig.set(2);
    isAuthSig.set(false);
    userSig.set(null);
    validTokenSig.set(null);
    TestBed.flushEffects();

    expect(store.orders().status).toBe('idle');
    expect(store.orders().data).toBeNull();
    expect(store.lastFullRefreshAt()).toBeNull();
    expect(store.lastRefreshAttemptAt()).toBeNull();

    pendingOrders$.next({
      success: true,
      message: 'OK',
      data: { totalOrders: 99, pendingOrders: 5, confirmedOrders: 0, processingOrders: 0, shippedOrders: 0, deliveredOrders: 0, cancelledOrders: 0, failedOrders: 0 },
      timestamp: '',
    });
    expect(store.orders().data).toBeNull();
  });

  it('wipes all metrics cleanly on ADMIN-to-ADMIN switch, same-user epoch change, and 401/403 failure', () => {
    const admin2Orders$ = new Subject<unknown>();
    const healthyResponse = (endpoint: string) => {
      switch (endpoint) {
        case '/products':
          return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 1, totalElements: 12, totalPages: 12, first: true, last: false, empty: false }, timestamp: '' });
        case '/categories':
          return of({ success: true, message: 'OK', data: [{ id: 1, name: 'Audio', description: null, status: 'ACTIVE', createdAt: '' }], timestamp: '' });
        case '/orders/stats':
          return of({ success: true, message: 'OK', data: { totalOrders: 6, pendingOrders: 1, confirmedOrders: 5, processingOrders: 0, shippedOrders: 0, deliveredOrders: 0, cancelledOrders: 0, failedOrders: 0 }, timestamp: '' });
        case '/inventory/paged':
          return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 5, totalElements: 0, totalPages: 0 }, timestamp: '' });
        case '/payments/stats':
          return of({ success: true, message: 'OK', data: { totalPayments: 5, successfulPayments: 5, failedPayments: 0, pendingPayments: 0, refundedPayments: 0 }, timestamp: '' });
        default:
          return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 1, totalElements: 0, totalPages: 0, first: true, last: true, empty: true }, timestamp: '' });
      }
    };

    const { store, isAuthSig, epochSig, userSig, validTokenSig, getSpy } = setup(
      vi.fn(healthyResponse),
    );
    isAuthSig.set(true);
    userSig.set({ userId: 1, email: 'admin1@brevik.test', firstName: 'A1', lastName: 'Ops', role: 'ADMIN' });
    validTokenSig.set('admin-1-jwt');
    TestBed.flushEffects();

    store.loadOverview();
    expect(store.allDomainsVerified()).toBe(true);
    expect(store.lastFullRefreshAt()).toBeTruthy();

    // 1) Same-user sessionEpoch increment wipes immediately
    epochSig.set(2);
    TestBed.flushEffects();
    expect(store.orders().status).toBe('idle');
    expect(store.orders().data).toBeNull();
    expect(store.lastFullRefreshAt()).toBeNull();

    // Reload for ADMIN 1, then direct ADMIN-to-ADMIN switch mid-flight
    getSpy.mockImplementation((endpoint: string) =>
      endpoint === '/orders/stats' ? admin2Orders$.asObservable() : healthyResponse(endpoint),
    );
    store.loadOverview();
    expect(store.isRefreshing()).toBe(true);
    epochSig.set(3);
    userSig.set({ userId: 2, email: 'admin2@brevik.test', firstName: 'A2', lastName: 'Ops', role: 'ADMIN' });
    validTokenSig.set('admin-2-jwt');
    TestBed.flushEffects();

    expect(store.products().data).toBeNull();
    expect(store.lastRefreshAttemptAt()).toBeNull();
    admin2Orders$.next({
      success: true,
      message: 'OK',
      data: { totalOrders: 88, pendingOrders: 1, confirmedOrders: 0, processingOrders: 0, shippedOrders: 0, deliveredOrders: 0, cancelledOrders: 0, failedOrders: 0 },
      timestamp: '',
    });
    expect(store.orders().data).toBeNull();

    // 2) Reload full 6/6 as ADMIN 2, then hit 403 on payments refresh -> wipes ALL slots (never keeps stale admin data)
    getSpy.mockImplementation(healthyResponse);
    store.loadOverview();
    expect(store.orders().data?.totalOrders).toBe(6);

    getSpy.mockImplementation((endpoint: string) =>
      endpoint === '/payments/stats'
        ? throwError(() => makeApiError(403, 'Forbidden'))
        : healthyResponse(endpoint),
    );
    store.loadOverview();
    expect(store.payments().status).toBe('unauthorized');
    expect(store.orders().status).toBe('unauthorized');
    expect(store.orders().data).toBeNull();
    expect(store.products().data).toBeNull();
    expect(store.lastFullRefreshAt()).toBeNull();
    expect(store.lastRefreshAttemptAt()).toBeNull();
  });
});
