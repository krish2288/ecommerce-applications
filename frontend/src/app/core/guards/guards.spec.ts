import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, Routes } from '@angular/router';
import { AuthStore } from '../auth/auth.store';
import { adminRoleGuard } from './admin-role.guard';
import { authGuard } from './auth.guard';
import { guestGuard } from './guest.guard';

@Component({ standalone: true, template: '<p>Dummy</p>' })
class DummyRouteComponent {}

const TEST_ROUTES: Routes = [
  { path: '', component: DummyRouteComponent },
  { path: 'auth/login', component: DummyRouteComponent, canActivate: [guestGuard] },
  { path: 'account/orders', component: DummyRouteComponent, canActivate: [authGuard] },
  { path: 'admin', component: DummyRouteComponent, canActivate: [adminRoleGuard] },
  { path: 'forbidden', component: DummyRouteComponent },
  { path: 'catalog', component: DummyRouteComponent },
];

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function makeToken(userId: number, email: string, role: 'CUSTOMER' | 'ADMIN', offsetSec = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + offsetSec;
  return `${encodeBase64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${encodeBase64Url(
    JSON.stringify({ sub: String(userId), email, role, exp }),
  )}.test-sig`;
}

describe('Core route guards', () => {
  let router: Router;
  let authStore: AuthStore;

  beforeEach(() => {
    globalThis.sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideRouter(TEST_ROUTES)],
    });
    router = TestBed.inject(Router);
    authStore = TestBed.inject(AuthStore);
  });

  afterEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('authGuard redirects unauthenticated navigation to /auth/login with safe returnUrl', async () => {
    await router.navigateByUrl('/account/orders');
    expect(router.url).toBe('/auth/login?returnUrl=%2Faccount%2Forders');
  });

  it('authGuard allows authenticated sessions with a valid token', async () => {
    authStore.setAuthenticatedSession({
      token: makeToken(5, 'customer@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 5,
      email: 'customer@brevik.test',
      firstName: 'Ananya',
      lastName: 'Das',
      role: 'CUSTOMER',
    });

    await router.navigateByUrl('/account/orders');
    expect(router.url).toBe('/account/orders');
  });

  it('adminRoleGuard redirects CUSTOMER users to /forbidden and allows ADMIN users', async () => {
    authStore.setAuthenticatedSession({
      token: makeToken(6, 'customer@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 6,
      email: 'customer@brevik.test',
      firstName: 'Ananya',
      lastName: 'Das',
      role: 'CUSTOMER',
    });

    await router.navigateByUrl('/admin');
    expect(router.url).toBe('/forbidden');

    authStore.setAuthenticatedSession({
      token: makeToken(1, 'admin@brevik.test', 'ADMIN'),
      type: 'Bearer',
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Vikram',
      lastName: 'Rao',
      role: 'ADMIN',
    });

    await router.navigateByUrl('/admin');
    expect(router.url).toBe('/admin');
  });

  it('guestGuard redirects authenticated users away from /auth/login using sanitized returnUrl query params', async () => {
    await router.navigateByUrl('/auth/login');
    expect(router.url).toBe('/auth/login');

    await router.navigateByUrl('/catalog');

    authStore.setAuthenticatedSession({
      token: makeToken(7, 'customer@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 7,
      email: 'customer@brevik.test',
      firstName: 'Maya',
      lastName: 'Iyer',
      role: 'CUSTOMER',
    });

    await router.navigateByUrl('/auth/login?returnUrl=%2Fcatalog%3FcategoryId%3D2');
    expect(router.url).toBe('/catalog?categoryId=2');

    await router.navigateByUrl('/auth/login?returnUrl=https%3A%2F%2Fevil.example%2Fphish');
    expect(router.url).toBe('/');
  });
});
