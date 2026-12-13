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
    loadComponent: loadRouteStatus,
    title: 'Checkout — BREVIK',
    data: {
      kind: 'upcoming',
      eyebrow: 'CHECKOUT WORKFLOW',
      title: 'Checkout & Payment',
      description:
        'Shipping address entry, stock reservation, and payment processing are scheduled for Phase 9.7.',
      scheduledPhase: 'Phase 9.7',
      primaryActionLabel: 'Return to Storefront Home',
      primaryActionRoute: '/',
    } satisfies RouteStatusData,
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
        loadComponent: loadRouteStatus,
        title: 'Product Details — BREVIK',
        data: {
          kind: 'upcoming',
          eyebrow: 'PRODUCT DETAILS',
          title: 'Product Detail Page',
          description:
            'Full product specifications, inventory status, and add-to-bag actions are scheduled for Phase 9.7.',
          scheduledPhase: 'Phase 9.7',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
      },
      {
        path: 'catalog',
        loadComponent: loadRouteStatus,
        title: 'Catalog — BREVIK',
        data: {
          kind: 'upcoming',
          eyebrow: 'CATALOG DISCOVERY',
          title: 'Product Catalog',
          description:
            'Category browsing, filtering, sorting, and product listings are scheduled for Phase 9.6.',
          scheduledPhase: 'Phase 9.6',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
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
        loadComponent: loadRouteStatus,
        title: 'Search Catalog — BREVIK',
        data: {
          kind: 'upcoming',
          eyebrow: 'CATALOG SEARCH',
          title: 'Catalog Search Results',
          description:
            'Keyword search and product discovery filters are scheduled for Phase 9.6.',
          scheduledPhase: 'Phase 9.6',
          primaryActionLabel: 'View Catalog Overview',
          primaryActionRoute: '/catalog',
        } satisfies RouteStatusData,
      },
      {
        path: 'cart',
        canActivate: [authGuard],
        loadComponent: loadRouteStatus,
        title: 'Shopping Bag — BREVIK',
        data: {
          kind: 'upcoming',
          eyebrow: 'SHOPPING BAG',
          title: 'Full Shopping Bag',
          description:
            'Cart quantity controls, item removal, and checkout handoff are scheduled for Phase 9.7.',
          scheduledPhase: 'Phase 9.7',
          primaryActionLabel: 'Return to Storefront Home',
          primaryActionRoute: '/',
        } satisfies RouteStatusData,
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
