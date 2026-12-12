import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthStore } from '../auth/auth.store';
import { provideApiGatewayConfig } from '../config/api.config';
import { ApiError } from '../errors/api-error.model';
import { authInterceptor } from './auth.interceptor';
import { errorInterceptor } from './error.interceptor';

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function makeToken(userId: number, email: string, role: 'CUSTOMER' | 'ADMIN'): string {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${encodeBase64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${encodeBase64Url(
    JSON.stringify({ sub: String(userId), email, role, exp }),
  )}.test-sig`;
}

describe('errorInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let authStore: AuthStore;

  beforeEach(() => {
    globalThis.sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideApiGatewayConfig({ baseUrl: 'http://localhost:8080', apiPrefix: '/api' }),
        provideHttpClient(withInterceptors([authInterceptor, errorInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    authStore = TestBed.inject(AuthStore);
  });

  afterEach(() => {
    httpMock.verify();
    globalThis.sessionStorage.clear();
  });

  it('expires the authenticated session on protected 401 when epoch matches', () => {
    authStore.setAuthenticatedSession({
      token: makeToken(21, 'buyer@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 21,
      email: 'buyer@brevik.test',
      firstName: 'Dev',
      lastName: 'Kulkarni',
      role: 'CUSTOMER',
    });

    let capturedError: ApiError | undefined;
    http.get('http://localhost:8080/api/users/me').subscribe({
      error: (err: ApiError) => {
        capturedError = err;
      },
    });

    const req = httpMock.expectOne('http://localhost:8080/api/users/me');
    req.flush(
      { success: false, message: 'Token expired', errorCode: 'UNAUTHORIZED' },
      { status: 401, statusText: 'Unauthorized' },
    );

    expect(capturedError?.kind).toBe('UNAUTHORIZED');
    expect(capturedError?.status).toBe(401);
    expect(authStore.isAnonymous()).toBe(true);
  });

  it('preserves session when login returns 401 and when protected endpoints return 403 or 404', () => {
    authStore.setAuthenticatedSession({
      token: makeToken(21, 'buyer@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 21,
      email: 'buyer@brevik.test',
      firstName: 'Dev',
      lastName: 'Kulkarni',
      role: 'CUSTOMER',
    });

    let loginErr: ApiError | undefined;
    http.post('http://localhost:8080/api/auth/login', { email: 'x@y.com', password: 'bad' }).subscribe({
      error: (err: ApiError) => {
        loginErr = err;
      },
    });
    httpMock
      .expectOne('http://localhost:8080/api/auth/login')
      .flush(
        { success: false, message: 'Invalid credentials', errorCode: 'INVALID_CREDENTIALS' },
        { status: 401, statusText: 'Unauthorized' },
      );

    expect(loginErr?.errorCode).toBe('INVALID_CREDENTIALS');
    expect(authStore.isAuthenticated()).toBe(true);

    http.get('http://localhost:8080/api/admin/orders').subscribe({ error: () => undefined });
    httpMock
      .expectOne('http://localhost:8080/api/admin/orders')
      .flush({ success: false, message: 'Forbidden' }, { status: 403, statusText: 'Forbidden' });
    expect(authStore.isAuthenticated()).toBe(true);

    http.get('http://localhost:8080/api/products/9999').subscribe({ error: () => undefined });
    httpMock
      .expectOne('http://localhost:8080/api/products/9999')
      .flush({ success: false, message: 'Not Found' }, { status: 404, statusText: 'Not Found' });
    expect(authStore.isAuthenticated()).toBe(true);
  });

  it('does not clear a newer session if an older request 401 resolves later', () => {
    authStore.setAuthenticatedSession({
      token: makeToken(1, 'first@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 1,
      email: 'first@brevik.test',
      firstName: 'First',
      lastName: 'User',
      role: 'CUSTOMER',
    });

    http.get('http://localhost:8080/api/orders').subscribe({ error: () => undefined });
    const staleReq = httpMock.expectOne('http://localhost:8080/api/orders');

    authStore.setAuthenticatedSession({
      token: makeToken(2, 'second@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 2,
      email: 'second@brevik.test',
      firstName: 'Second',
      lastName: 'User',
      role: 'CUSTOMER',
    });

    staleReq.flush({ success: false, message: 'Expired' }, { status: 401, statusText: 'Unauthorized' });

    expect(authStore.isAuthenticated()).toBe(true);
    expect(authStore.user()?.userId).toBe(2);
  });
});
