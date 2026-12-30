import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { AdminOverviewPage } from './admin-overview';

describe('AdminOverviewPage', () => {
  it('renders verified metrics, partial degradation warnings, genuine zeros, and zero mutation controls', async () => {
    const adminUser: AuthUser = {
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    };

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      switch (endpoint) {
        case '/products':
          return of({
            success: true,
            message: 'OK',
            data: { content: [], number: 0, size: 1, totalElements: 31, totalPages: 31, first: true, last: false, empty: false },
            timestamp: '',
          });
        case '/categories':
          return of({
            success: true,
            message: 'OK',
            data: [{ id: 1, name: 'Electronics', description: null, status: 'ACTIVE', createdAt: '' }],
            timestamp: '',
          });
        case '/orders/stats':
          return of({
            success: true,
            message: 'OK',
            data: {
              totalOrders: 12,
              pendingOrders: 3,
              confirmedOrders: 6,
              processingOrders: 1,
              shippedOrders: 1,
              deliveredOrders: 1,
              cancelledOrders: 0,
              failedOrders: 0,
            },
            timestamp: '',
          });
        case '/inventory/paged':
          return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 5, totalElements: 0, totalPages: 0 }, timestamp: '' });
        case '/payments/stats':
          return throwError(
            () =>
              new ApiError({
                kind: 'SERVER',
                status: 503,
                errorCode: 'UNAVAILABLE',
                message: 'Payment service unavailable',
                fieldErrors: null,
                requestId: null,
                timestamp: null,
                path: '/payments/stats',
                isNetworkError: false,
              }),
          );
        default:
          return of({
            success: true,
            message: 'OK',
            data: { content: [], number: 0, size: 1, totalElements: 2, totalPages: 2, first: true, last: false, empty: false },
            timestamp: '',
          });
      }
    });

    TestBed.configureTestingModule({
      imports: [AdminOverviewPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            isAdmin: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: signal<AuthUser | null>(adminUser).asReadonly(),
            getValidToken: () => 'admin-jwt',
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(AdminOverviewPage);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Operational Overview');
    expect(el.textContent).toContain('Partial refresh at');
    expect(el.textContent).toContain('5/6 domains verified');
    expect(el.textContent).toContain('31');
    expect(el.textContent).toContain('12');
    expect(el.textContent).toContain('3 pending');
    expect(el.textContent).toContain('Verified 0 low-stock SKUs');
    expect(el.textContent).toContain('Partial service degradation');
    expect(el.textContent).toContain('Payment service unavailable');
    expect(el.textContent).toContain('OUT_FOR_DELIVERY');
    expect(el.textContent).toContain('simulated in development');
    expect(el.querySelector('a[href="/admin/products"]')).toBeTruthy();
    expect(el.querySelector('a[href="/admin/inventory"]')).toBeTruthy();
    expect(el.querySelector('a[href="/admin/notifications"]')).toBeTruthy();

    // Ensure detailed domain summary panels expose explicit stale warning & badge when a later refresh fails
    getSpy.mockImplementation((endpoint: string) => {
      if (endpoint === '/orders/stats') {
        return throwError(
          () =>
            new ApiError({
              kind: 'SERVER',
              status: 503,
              errorCode: 'UNAVAILABLE',
              message: 'Order service down',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/orders/stats',
              isNetworkError: false,
            }),
        );
      }
      if (endpoint === '/payments/stats') {
        return throwError(
          () =>
            new ApiError({
              kind: 'SERVER',
              status: 503,
              errorCode: 'UNAVAILABLE',
              message: 'Payment service unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/payments/stats',
              isNetworkError: false,
            }),
        );
      }
      return of({
        success: true,
        message: 'OK',
        data: endpoint === '/inventory/paged' ? { content: [], number: 0, size: 5, totalElements: 0, totalPages: 0 } : endpoint === '/categories' ? [{ id: 1, name: 'Electronics', description: null, status: 'ACTIVE', createdAt: '' }] : { content: [], number: 0, size: 1, totalElements: 31, totalPages: 31, first: true, last: false, empty: false },
        timestamp: '',
      });
    });

    const refreshBtn = el.querySelector('button') as HTMLButtonElement;
    refreshBtn.click();
    await fixture.whenStable();

    const ordersPanel = el.querySelector('[aria-labelledby="ao-orders-heading"]') as HTMLElement;
    expect(ordersPanel.classList.contains('ao-panel--stale')).toBe(true);
    expect(ordersPanel.textContent).toContain('Stale');
    expect(ordersPanel.textContent).toContain('Order service down');

    // Ensure overview exposes zero write action buttons (no add stock / refund / retry)
    const buttons = Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '');
    expect(buttons.length).toBe(1);
    expect(buttons[0]).toContain('Refresh');
  });
});
