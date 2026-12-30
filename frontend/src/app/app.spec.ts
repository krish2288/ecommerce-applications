import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from './core/api/api-client';
import { AuthStore } from './core/auth/auth.store';
import { App } from './app';
import { routes } from './app.routes';

function createUnsignedJwt(sub: string, email: string, role: string): string {
  const b64u = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({
    sub,
    email,
    role,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
}

describe('App', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter(routes),
        {
          provide: ApiClient,
          useValue: {
            post: vi.fn(() => of({ data: null })),
            get: vi.fn().mockImplementation((endpoint: string) => {
              if (endpoint === '/users/me') {
                return of({
                  success: true,
                  message: 'OK',
                  data: {
                    id: 10,
                    firstName: 'Aria',
                    lastName: 'Kerr',
                    email: 'aria@brevik.test',
                    phone: '+15550109900',
                    role: 'CUSTOMER',
                    status: 'ACTIVE',
                    createdAt: '2026-03-01T00:00:00Z',
                  },
                  timestamp: '',
                });
              }
              if (endpoint === '/notifications/unread-count') {
                return of({ success: true, message: 'OK', data: { count: 0 }, timestamp: '' });
              }
              if (endpoint === '/cart') {
                return of({
                  success: true,
                  message: 'OK',
                  data: { id: 1, customerId: 10, items: [], subtotal: 0, totalItems: 0 },
                  timestamp: '',
                });
              }
              if (endpoint === '/products/5') {
                return of({
                  success: true,
                  message: 'OK',
                  data: {
                    id: 5,
                    sku: 'ELEC-005',
                    name: 'Mechanical Gaming Keyboard',
                    description: 'RGB backlit mechanical keyboard with tactile switches',
                    categoryId: 1,
                    categoryName: 'Electronics',
                    brand: 'GamePro',
                    price: 89.99,
                    discountPercentage: 20,
                    finalPrice: 71.99,
                    imageUrl: null,
                    rating: 4.6,
                    status: 'ACTIVE',
                    createdAt: '2026-01-10T00:00:00Z',
                  },
                  timestamp: '',
                });
              }
              if (endpoint === '/inventory/5') {
                return of({
                  success: true,
                  message: 'OK',
                  data: {
                    id: 5,
                    productId: 5,
                    sku: 'ELEC-005',
                    availableQuantity: 12,
                    reservedQuantity: 0,
                    reorderLevel: 5,
                    warehouseLocation: 'WH-01',
                    stockStatus: 'IN_STOCK',
                    updatedAt: '2026-04-12T00:00:00Z',
                  },
                  timestamp: '',
                });
              }
              if (endpoint === '/inventory/check/5') {
                return of({ success: true, message: 'OK', data: true, timestamp: '' });
              }
              if (
                endpoint === '/products' ||
                endpoint === '/products/filter' ||
                endpoint === '/products/search'
              ) {
                return of({
                  success: true,
                  message: 'OK',
                  data: {
                    content: [],
                    number: 0,
                    size: 12,
                    totalElements: 0,
                    totalPages: 0,
                    last: true,
                    first: true,
                    empty: true,
                  },
                  timestamp: '',
                });
              }
              if (endpoint === '/orders/my') {
                return of({
                  success: true,
                  message: 'OK',
                  data: {
                    content: [],
                    number: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                    first: true,
                    last: true,
                    empty: true,
                  },
                  timestamp: '',
                });
              }
              if (endpoint === '/orders/91') {
                return of({
                  success: true,
                  message: 'OK',
                  data: {
                    id: 91,
                    orderNumber: 'ORD-091',
                    customerId: 10,
                    totalAmount: 100,
                    taxAmount: 18,
                    shippingAmount: 0,
                    finalAmount: 118,
                    orderStatus: 'PENDING',
                    paymentStatus: 'PENDING',
                    paymentClaimStatus: 'NONE',
                    inventoryStatus: 'RESERVED',
                    reconciliationStatus: 'NONE',
                    shippingAddress: '420 Mercer Street, NY',
                    failureReason: null,
                    items: [],
                    createdAt: '2026-12-13T12:00:00Z',
                  },
                  timestamp: '',
                });
              }
              if (endpoint === '/payments/order/91') {
                return of({ success: true, message: 'OK', data: null, timestamp: '' });
              }
              return of({ success: true, message: 'OK', data: [], timestamp: '' });
            }),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(AuthStore).initializeSession();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function signInAsCustomer(): void {
    const token = createUnsignedJwt('10', 'aria@brevik.test', 'CUSTOMER');
    TestBed.inject(AuthStore).setAuthenticatedSession({
      token,
      type: 'Bearer',
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });
  }

  it('should create the root shell', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('renders public layouts and redirects anonymous users away from protected routes', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/');
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();
    expect(compiled.querySelector('app-home-page')).toBeTruthy();
    expect(compiled.querySelector('h1')?.textContent?.trim()).toBe('Beyond the Ordinary Everyday');

    // Canonical /products/:id renders lazy ProductDetailsPage inside StorefrontLayout
    await router.navigateByUrl('/products/5');
    await fixture.whenStable();
    expect(router.url).toBe('/products/5');
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();
    expect(compiled.querySelector('app-product-details-page')).toBeTruthy();

    // Anonymous /account/profile redirects to /auth/login?returnUrl=%2Faccount%2Fprofile
    await router.navigateByUrl('/account/profile');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Fprofile');
    expect(compiled.querySelector('app-auth-layout')).toBeTruthy();
    expect(compiled.querySelector('app-storefront-layout')).toBeNull();

    // Anonymous /cart redirects to /auth/login?returnUrl=%2Fcart
    await router.navigateByUrl('/cart');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/login?returnUrl=%2Fcart');
    expect(compiled.querySelector('app-auth-layout')).toBeTruthy();

    // Anonymous /checkout?mode=buyNow preserves validated Buy Now returnUrl cleanly
    await router.navigateByUrl('/checkout?mode=buyNow&productId=5&qty=2');
    await fixture.whenStable();
    expect(router.url).toContain('/auth/login?returnUrl=');
    expect(decodeURIComponent(router.url)).toContain('/checkout?mode=buyNow&productId=5&qty=2');

    // Anonymous /checkout/order/91 redirects to login with returnUrl
    await router.navigateByUrl('/checkout/order/91');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/login?returnUrl=%2Fcheckout%2Forder%2F91');

    // Register route uses AuthLayout
    await router.navigateByUrl('/auth/register');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/register');
    expect(compiled.querySelector('app-register-page')).toBeTruthy();
  }, 15000);

  it('redirects signed-in customers from guest pages and protects customer and admin routes', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const compiled = fixture.nativeElement as HTMLElement;
    await router.navigateByUrl('/auth/register');
    await fixture.whenStable();
    signInAsCustomer();

    // /auth/login redirects authenticated user away via guestGuard
    await router.navigateByUrl('/auth/login');
    await fixture.whenStable();
    expect(router.url).toBe('/');

    // /account resolves to /account/orders inside AccountLayout & StorefrontLayout
    await router.navigateByUrl('/account');
    await fixture.whenStable();
    expect(router.url).toBe('/account/orders');
    expect(compiled.querySelector('app-account-layout')).toBeTruthy();
    expect(compiled.querySelector('app-order-history-page')).toBeTruthy();

    // /account/orders/91 resolves to lazy OrderDetailPage inside AccountLayout & StorefrontLayout
    await router.navigateByUrl('/account/orders/91');
    await fixture.whenStable();
    expect(router.url).toBe('/account/orders/91');
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();
    expect(compiled.querySelector('app-account-layout')).toBeTruthy();
    expect(compiled.querySelector('app-order-detail-page')).toBeTruthy();

    // /account/profile resolves inside AccountLayout
    await router.navigateByUrl('/account/profile');
    await fixture.whenStable();
    expect(router.url).toBe('/account/profile');
    expect(compiled.querySelector('app-profile-page')).toBeTruthy();

    // /cart resolves to lazy CartPage inside StorefrontLayout when authenticated
    await router.navigateByUrl('/cart');
    await fixture.whenStable();
    expect(router.url).toBe('/cart');
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();
    expect(compiled.querySelector('app-cart-page')).toBeTruthy();

    // /checkout resolves inside minimal CheckoutLayout when authenticated
    await router.navigateByUrl('/checkout');
    await fixture.whenStable();
    expect(router.url).toBe('/checkout');
    expect(compiled.querySelector('app-checkout-layout')).toBeTruthy();
    expect(compiled.querySelector('app-checkout-page')).toBeTruthy();

    // /checkout/order/91 renders OrderReviewPage inside CheckoutLayout when authenticated
    await router.navigateByUrl('/checkout/order/91');
    await fixture.whenStable();
    expect(router.url).toBe('/checkout/order/91');
    expect(compiled.querySelector('app-checkout-layout')).toBeTruthy();
    expect(compiled.querySelector('app-order-review-page')).toBeTruthy();

    // CUSTOMER blocked from /admin -> /forbidden
    await router.navigateByUrl('/admin');
    await fixture.whenStable();
    expect(router.url).toBe('/forbidden');
  }, 15000);

  it('protects /checkout/payment/:orderId with authGuard and renders lazy PaymentPage inside CheckoutLayout', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const compiled = fixture.nativeElement as HTMLElement;

    await router.navigateByUrl('/checkout/payment/91');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/login?returnUrl=%2Fcheckout%2Fpayment%2F91');

    signInAsCustomer();

    await router.navigateByUrl('/checkout/payment/91');
    await fixture.whenStable();
    expect(router.url).toBe('/checkout/payment/91');
    expect(compiled.querySelector('app-checkout-layout')).toBeTruthy();
    expect(compiled.querySelector('app-payment-page')).toBeTruthy();

    await router.navigateByUrl('/orders/91/confirmation');
    await fixture.whenStable();
    expect(router.url).toBe('/orders/91/confirmation');
    expect(compiled.querySelector('app-checkout-layout')).toBeTruthy();
    expect(compiled.querySelector('app-order-confirmation-page')).toBeTruthy();
  });

  it('normalizes /catalog/category/:id to /catalog?categoryId=:id and renders lazy CatalogPage & SearchPage inside StorefrontLayout', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/catalog/category/1');
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(router.url).toBe('/catalog?categoryId=1');
    expect(compiled.querySelector('app-storefront-layout')).toBeTruthy();
    expect(compiled.querySelector('app-catalog-page')).toBeTruthy();

    await router.navigateByUrl('/catalog/search?q=keyboard');
    await fixture.whenStable();
    expect(router.url).toBe('/catalog/search?q=keyboard');
    expect(compiled.querySelector('app-search-page')).toBeTruthy();
  });

  it('guards /admin routes for guest/CUSTOMER and loads AdminLayout & AdminOverviewPage for ADMIN', async () => {
    const fixture = TestBed.createComponent(App);
    const router = TestBed.inject(Router);
    const authStore = TestBed.inject(AuthStore);
    const apiClient = TestBed.inject(ApiClient) as unknown as { get: ReturnType<typeof vi.fn> };
    const compiled = fixture.nativeElement as HTMLElement;

    // Guest redirected to login with safe returnUrl
    await router.navigateByUrl('/admin/overview');
    await fixture.whenStable();
    expect(router.url).toBe('/auth/login?returnUrl=%2Fadmin%2Foverview');

    // Configure admin mock endpoints cleanly for ADMIN navigation
    apiClient.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/products') {
        return of({
          success: true,
          message: 'OK',
          data: { content: [], number: 0, size: 1, totalElements: 31, totalPages: 31, first: true, last: false, empty: false },
          timestamp: '',
        });
      }
      if (endpoint === '/categories') {
        return of({
          success: true,
          message: 'OK',
          data: [{ id: 1, name: 'Electronics', description: null, status: 'ACTIVE', createdAt: '' }],
          timestamp: '',
        });
      }
      if (endpoint === '/orders' || endpoint === '/orders/customer/10') {
        return of({
          success: true,
          message: 'OK',
          data: { content: [], number: 0, size: 20, totalElements: 0, totalPages: 0, first: true, last: true, empty: true },
          timestamp: '',
        });
      }
      if (endpoint === '/orders/stats') {
        return of({
          success: true,
          message: 'OK',
          data: { totalOrders: 10, pendingOrders: 2, confirmedOrders: 8, processingOrders: 0, shippedOrders: 0, deliveredOrders: 0, cancelledOrders: 0, failedOrders: 0 },
          timestamp: '',
        });
      }
      if (endpoint === '/inventory/paged') {
        return of({ success: true, message: 'OK', data: { content: [], number: 0, size: 5, totalElements: 0, totalPages: 0 }, timestamp: '' });
      }
      if (endpoint === '/payments/stats') {
        return of({
          success: true,
          message: 'OK',
          data: { totalPayments: 8, successfulPayments: 7, failedPayments: 1, pendingPayments: 0, refundedPayments: 0 },
          timestamp: '',
        });
      }
      if (endpoint === '/payments') {
        return of({
          success: true,
          message: 'OK',
          data: { content: [], number: 0, size: 20, totalElements: 0, totalPages: 0, first: true, last: true, empty: true },
          timestamp: '',
        });
      }
      if (endpoint === '/notifications/admin') {
        return of({
          success: true,
          message: 'OK',
          data: { content: [], number: 0, size: 1, totalElements: 0, totalPages: 0, first: true, last: true, empty: true },
          timestamp: '',
        });
      }
      return of({ success: true, message: 'OK', data: [], timestamp: '' });
    });

    const adminToken = createUnsignedJwt('1', 'admin@brevik.test', 'ADMIN');
    authStore.setAuthenticatedSession({
      token: adminToken,
      type: 'Bearer',
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Ops',
      lastName: 'Admin',
      role: 'ADMIN',
    });

    await router.navigateByUrl('/admin');
    await fixture.whenStable();
    expect(router.url).toBe('/admin/overview');
    expect(compiled.querySelector('app-admin-layout')).toBeTruthy();
    expect(compiled.querySelector('app-admin-overview-page')).toBeTruthy();

    await router.navigateByUrl('/admin/products');
    await fixture.whenStable();
    expect(router.url).toBe('/admin/products');
    expect(compiled.querySelector('app-admin-products-page')).toBeTruthy();

    await router.navigateByUrl('/admin/categories');
    await fixture.whenStable();
    expect(router.url).toBe('/admin/categories');
    expect(compiled.querySelector('app-admin-categories-page')).toBeTruthy();

    await router.navigateByUrl('/admin/inventory');
    await fixture.whenStable();
    expect(router.url).toBe('/admin/inventory');
    expect(compiled.querySelector('app-admin-inventory-page')).toBeTruthy();

    await router.navigateByUrl('/admin/orders');
    await fixture.whenStable();
    expect(router.url).toBe('/admin/orders');
    expect(compiled.querySelector('app-admin-orders-page')).toBeTruthy();

    await router.navigateByUrl('/admin/payments');
    await fixture.whenStable();
    expect(router.url).toBe('/admin/payments');
    expect(compiled.querySelector('app-admin-payments-page')).toBeTruthy();
  });
});
