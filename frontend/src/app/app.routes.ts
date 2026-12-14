import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { adminRoleGuard } from './core/guards/admin-role.guard';
import { authGuard } from './core/guards/auth.guard';
import { guestGuard } from './core/guards/guest.guard';
import { profileUnsavedGuard } from './features/account/data/profile-unsaved.guard';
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
    loadComponent: () =>
      import('./layouts/admin/admin-layout').then((m) => m.AdminLayout),
    children: [
      {
        path: '',
        pathMatch: 'full',
        redirectTo: 'overview',
      },
      {
        path: 'overview',
        loadComponent: () =>
          import('./features/admin/pages/overview/admin-overview').then(
            (m) => m.AdminOverviewPage,
          ),
        title: 'Operational Overview — BREVIK Admin',
      },
      {
        path: 'products',
        loadComponent: loadRouteStatus,
        title: 'Products — BREVIK Admin',
        data: {
          kind: 'upcoming',
          eyebrow: 'COMMERCE MANAGEMENT',
          title: 'Product Catalog Administration',
          description:
            'Product creation, status updates, and soft deactivation will be activated in Phase 9.12.2.',
          scheduledPhase: 'Phase 9.12.2',
          primaryActionLabel: 'Return to Operational Overview',
          primaryActionRoute: '/admin/overview',
        } satisfies RouteStatusData,
      },
      {
        path: 'categories',
        loadComponent: loadRouteStatus,
        title: 'Categories — BREVIK Admin',
        data: {
          kind: 'upcoming',
          eyebrow: 'COMMERCE MANAGEMENT',
          title: 'Category Administration',
          description:
            'Category management with in-use conflict protection will be activated in Phase 9.12.2.',
          scheduledPhase: 'Phase 9.12.2',
          primaryActionLabel: 'Return to Operational Overview',
          primaryActionRoute: '/admin/overview',
        } satisfies RouteStatusData,
      },
      {
        path: 'inventory',
        loadComponent: loadRouteStatus,
        title: 'Inventory — BREVIK Admin',
        data: {
          kind: 'upcoming',
          eyebrow: 'COMMERCE MANAGEMENT',
          title: 'Warehouse Inventory Operations',
          description:
            'Low-stock queue, stock additions, and threshold controls will be activated in Phase 9.13.',
          scheduledPhase: 'Phase 9.13',
          primaryActionLabel: 'Return to Operational Overview',
          primaryActionRoute: '/admin/overview',
        } satisfies RouteStatusData,
      },
      {
        path: 'orders',
        loadComponent: loadRouteStatus,
        title: 'Orders — BREVIK Admin',
        data: {
          kind: 'upcoming',
          eyebrow: 'COMMERCE MANAGEMENT',
          title: 'Order Operations',
          description:
            'Order inspection and strict lifecycle status transitions will be activated in Phase 9.13.',
          scheduledPhase: 'Phase 9.13',
          primaryActionLabel: 'Return to Operational Overview',
          primaryActionRoute: '/admin/overview',
        } satisfies RouteStatusData,
      },
      {
        path: 'payments',
        loadComponent: loadRouteStatus,
        title: 'Payments — BREVIK Admin',
        data: {
          kind: 'upcoming',
          eyebrow: 'FINANCIAL & DELIVERY',
          title: 'Payments & Refund Operations',
          description:
            'Payment settlement inspection, event retries, and idempotent refunds will be activated in Phase 9.14.',
          scheduledPhase: 'Phase 9.14',
          primaryActionLabel: 'Return to Operational Overview',
          primaryActionRoute: '/admin/overview',
        } satisfies RouteStatusData,
      },
      {
        path: 'notifications',
        loadComponent: loadRouteStatus,
        title: 'Notifications — BREVIK Admin',
        data: {
          kind: 'upcoming',
          eyebrow: 'FINANCIAL & DELIVERY',
          title: 'Notification Delivery Operations',
          description:
            'Delivery failure inspection and bounded simulation retries will be activated in Phase 9.14.',
          scheduledPhase: 'Phase 9.14',
          primaryActionLabel: 'Return to Operational Overview',
          primaryActionRoute: '/admin/overview',
        } satisfies RouteStatusData,
      },
    ],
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
        canActivate: [authGuard],
        loadComponent: () =>
          import('./layouts/account/account-layout').then((m) => m.AccountLayout),
        children: [
          {
            path: '',
            pathMatch: 'full',
            redirectTo: 'orders',
          },
          {
            path: 'profile',
            canDeactivate: [profileUnsavedGuard],
            loadComponent: () =>
              import('./features/account/pages/profile/profile').then((m) => m.ProfilePage),
            title: 'My Profile — BREVIK',
          },
          {
            path: 'orders',
            loadComponent: () =>
              import('./features/orders/pages/order-history/order-history').then(
                (m) => m.OrderHistoryPage,
              ),
            title: 'My Orders — BREVIK',
          },
          {
            path: 'orders/:id',
            loadComponent: () =>
              import('./features/orders/pages/order-detail/order-detail').then(
                (m) => m.OrderDetailPage,
              ),
            title: 'Order Details — BREVIK',
          },
          {
            path: 'payments',
            loadComponent: () =>
              import('./features/payments/pages/payment-history/payment-history').then(
                (m) => m.PaymentHistoryPage,
              ),
            title: 'Payment History — BREVIK',
          },
          {
            path: 'payments/:id',
            loadComponent: () =>
              import('./features/payments/pages/payment-detail/payment-detail').then(
                (m) => m.PaymentDetailPage,
              ),
            title: 'Payment Details — BREVIK',
          },
          {
            path: 'notifications',
            loadComponent: () =>
              import('./features/notifications/pages/notifications/notifications').then(
                (m) => m.NotificationsPage,
              ),
            title: 'Notifications — BREVIK',
          },
        ],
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
