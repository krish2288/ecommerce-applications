import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { adminRoleGuard } from './core/guards/admin-role.guard';
import { authGuard } from './core/guards/auth.guard';
import { guestGuard } from './core/guards/guest.guard';
import { RouteStatusData } from './features/system/route-status/route-status';

const loadRouteStatus = () =>
  import('./features/system/route-status/route-status').then((m) => m.RouteStatus);

export const routes: Routes = [
  {
    path: 'auth',
    loadComponent: () =>
      import('./layouts/auth/auth-layout').then((m) => m.AuthLayout),
    children: [
      {
        path: 'login',
        canActivate: [guestGuard],
        loadComponent: () =>
          import('./features/auth/pages/login/login').then((m) => m.LoginPage),
        title: 'Sign In — BREVIK',
      },
      {
        path: 'register',
        canActivate: [guestGuard],
        loadComponent: () =>
          import('./features/auth/pages/register/register').then((m) => m.RegisterPage),
        title: 'Create Account — BREVIK',
      },
      {
        path: '',
        pathMatch: 'full',
        redirectTo: 'login',
      },
    ],
  },
  {
    path: 'checkout',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./layouts/checkout/checkout-layout').then((m) => m.CheckoutLayout),
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/checkout/pages/checkout/checkout').then((m) => m.CheckoutPage),
        title: 'Checkout — BREVIK',
      },
      {
        path: 'order/:orderId',
        loadComponent: () =>
          import('./features/checkout/pages/order-review/order-review').then(
            (m) => m.OrderReviewPage,
          ),
        title: 'Order Status & Reservation — BREVIK',
      },
      {
        path: 'payment/:orderId',
        loadComponent: () =>
          import('./features/payments/pages/payment/payment').then(
            (m) => m.PaymentPage,
          ),
        title: 'Complete Payment — BREVIK',
      },
    ],
  },
  {
    path: 'orders/:orderId/confirmation',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./layouts/checkout/checkout-layout').then((m) => m.CheckoutLayout),
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/orders/pages/order-confirmation/order-confirmation').then(
            (m) => m.OrderConfirmationPage,
          ),
        title: 'Order Confirmation — BREVIK',
      },
    ],
  },
  {
    path: 'admin',
    canActivate: [authGuard, adminRoleGuard],
    loadComponent: loadRouteStatus,
    title: 'Admin Workspace — BREVIK',
    data: {
      kind: 'upcoming',
      eyebrow: 'OPERATIONS WORKSPACE',
      title: 'BREVIK Admin Console',
      description:
        'Catalog administration, inventory adjustments, and order operations are scheduled for Phase 9.9.',
      scheduledPhase: 'Phase 9.9',
      primaryActionLabel: 'Return to Storefront Home',
      primaryActionRoute: '/',
    } satisfies RouteStatusData,
  },
  {
    path: '',
    loadComponent: () =>
      import('./layouts/storefront/storefront-layout').then((m) => m.StorefrontLayout),
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/home/pages/home/home').then((m) => m.HomePage),
        title: 'BREVIK — Curated Multi-Category Store',
      },
      {
        path: 'products/:id',
        loadComponent: () =>
          import('./features/catalog/pages/product-details/product-details').then(
            (m) => m.ProductDetailsPage,
          ),
        title: 'Product Details — BREVIK',
      },
      {
        path: 'catalog',
        loadComponent: () =>
          import('./features/catalog/pages/catalog/catalog').then((m) => m.CatalogPage),
        title: 'Catalog — BREVIK',
      },
      {
        path: 'catalog/category/:categoryId',
        pathMatch: 'full',
        redirectTo: ({ params }) =>
          inject(Router).createUrlTree(['/catalog'], {
            queryParams: { categoryId: params['categoryId'] },
          }),
      },
      {
        path: 'catalog/search',
        loadComponent: () =>
          import('./features/catalog/pages/search/search').then((m) => m.SearchPage),
        title: 'Search Catalog — BREVIK',
      },
      {
        path: 'cart',
        canActivate: [authGuard],
        loadComponent: () =>
          import('./features/cart/pages/cart/cart').then((m) => m.CartPage),
        title: 'Shopping Bag — BREVIK',
      },
      {
        path: 'account',
        pathMatch: 'full',
        redirectTo: 'account/profile',
      },
      {
        path: 'account/profile',
        canActivate: [authGuard],
        loadComponent: () =>
          import('./features/account/pages/profile/profile').then((m) => m.ProfilePage),
        title: 'My Profile — BREVIK',
      },
      {
        path: 'account/orders',
        canActivate: [authGuard],
        loadComponent: loadRouteStatus,
        title: 'My Orders — BREVIK',
        data: {
          kind: 'upcoming',
          eyebrow: 'ORDER HISTORY',
          title: 'My Orders',
          description:
            'Order tracking, status details, and cancellation options are scheduled for Phase 9.8.',
          scheduledPhase: 'Phase 9.8',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
      },
      {
        path: 'account/notifications',
        canActivate: [authGuard],
        loadComponent: loadRouteStatus,
        title: 'Notifications — BREVIK',
        data: {
          kind: 'upcoming',
          eyebrow: 'NOTIFICATIONS',
          title: 'Notification Center',
          description:
            'Account notifications and read-status management are scheduled for Phase 9.8.',
          scheduledPhase: 'Phase 9.8',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
      },
      {
        path: 'forbidden',
        loadComponent: loadRouteStatus,
        title: 'Access Restricted — BREVIK',
        data: {
          kind: 'forbidden',
          eyebrow: 'ACCESS CONTROL',
          title: 'Administrator access required',
          description:
            'Your current account does not have administrator privileges for this workspace.',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
      },
      {
        path: '**',
        loadComponent: loadRouteStatus,
        title: 'Page Not Found — BREVIK',
        data: {
          kind: 'not-found',
          eyebrow: 'ROUTE NOT FOUND',
          title: 'Page not found',
          description: 'The requested storefront route does not exist or has moved.',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
      },
    ],
  },
];
