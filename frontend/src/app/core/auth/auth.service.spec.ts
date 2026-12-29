import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideApiGatewayConfig } from '../config/api.config';
import { AuthResponse, UserProfile } from './auth.model';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { errorInterceptor } from '../interceptors/error.interceptor';
import { ToastService } from '../../shared/ui/toast/toast.service';
import { AuthService } from './auth.service';
import { AuthStore } from './auth.store';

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

describe('AuthService', () => {
  let service: AuthService;
  let authStore: AuthStore;
  let httpMock: HttpTestingController;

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
    service = TestBed.inject(AuthService);
    authStore = TestBed.inject(AuthStore);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
    globalThis.sessionStorage.clear();
  });

  it('logs in through /api/auth/login and stores the authenticated session', () => {
    let resolved: AuthResponse | undefined;
    const token = makeToken(77, 'shopper@example.com', 'CUSTOMER');

    service.login({ email: 'shopper@example.com', password: 'demo-password' }).subscribe((res) => {
      resolved = res;
    });

    const req = httpMock.expectOne('http://localhost:8080/api/auth/login');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ email: 'shopper@example.com', password: 'demo-password' });

    req.flush({
      success: true,
      message: 'Login successful',
      data: {
        token,
        type: 'Bearer',
        userId: 77,
        email: 'shopper@example.com',
        firstName: 'Sam',
        lastName: 'Patel',
        role: 'CUSTOMER',
      },
    });

    expect(resolved?.userId).toBe(77);
    expect(authStore.isAuthenticated()).toBe(true);
    expect(authStore.user()?.email).toBe('shopper@example.com');
  });

  it('registers via /api/auth/register, loads & updates profile via /api/users/me, and revokes the current session', () => {
    const token = makeToken(88, 'new@example.com', 'CUSTOMER');

    service
      .register({
        firstName: 'Neha',
        lastName: 'Verma',
        email: 'new@example.com',
        phone: '9999999999',
        password: 'demo-password',
      })
      .subscribe();

    const registerReq = httpMock.expectOne('http://localhost:8080/api/auth/register');
    expect(registerReq.request.method).toBe('POST');
    registerReq.flush(
      {
        success: true,
        message: 'Registered',
        data: {
          token,
          type: 'Bearer',
          userId: 88,
          email: 'new@example.com',
          firstName: 'Neha',
          lastName: 'Verma',
          role: 'CUSTOMER',
        },
      },
      { status: 201, statusText: 'Created' },
    );

    let profileResult: UserProfile | undefined;
    service.getProfile().subscribe((p) => {
      profileResult = p;
    });
    const getReq = httpMock.expectOne('http://localhost:8080/api/users/me');
    expect(getReq.request.method).toBe('GET');
    getReq.flush({
      success: true,
      message: 'OK',
      data: {
        id: 88,
        firstName: 'Neha',
        lastName: 'Verma',
        email: 'new@example.com',
        phone: '9999999999',
        role: 'CUSTOMER',
        status: 'ACTIVE',
        createdAt: '2026-04-01T10:00:00Z',
      },
    });
    expect(profileResult?.status).toBe('ACTIVE');

    service.updateProfile({ firstName: 'Neha', lastName: 'Sharma' }).subscribe();
    const putReq = httpMock.expectOne('http://localhost:8080/api/users/me');
    expect(putReq.request.method).toBe('PUT');
    putReq.flush({
      success: true,
      message: 'Updated',
      data: {
        id: 88,
        firstName: 'Neha',
        lastName: 'Sharma',
        email: 'new@example.com',
        phone: '9999999999',
        role: 'CUSTOMER',
        status: 'ACTIVE',
        createdAt: '2026-04-01T10:00:00Z',
      },
    });
    expect(authStore.user()?.lastName).toBe('Sharma');

    service.logout();
    expect(authStore.isAnonymous()).toBe(true);
    const logout = httpMock.expectOne('http://localhost:8080/api/auth/logout');
    expect(logout.request.method).toBe('POST');
    expect(logout.request.headers.get('Authorization')).toBe('Bearer ' + token);
    const toast = TestBed.inject(ToastService);
    expect(toast.count()).toBe(0);
    logout.flush(null, { status: 204, statusText: 'No Content' });
    expect(toast.toasts()[0]?.title).toBe('Signed out');
    service.logout();
    httpMock.expectNone(() => true);
    expect(authStore.isAnonymous()).toBe(true);
  });
  function signIn(id: number) {
    const email = 'user' + id + '@example.com';
    const token = makeToken(id, email, 'CUSTOMER');
    authStore.setAuthenticatedSession({
      userId: id, token, email, type: 'Bearer', role: 'CUSTOMER', firstName: 'Alex', lastName: 'Diaz',
    });
    return token;
  }

  it('keeps the new session if an old logout request returns 401', () => {
    const previous = signIn(11);
    service.logout();
    const logout = httpMock.expectOne('http://localhost:8080/api/auth/logout');
    expect(logout.request.headers.get('Authorization')).toBe('Bearer ' + previous);
    const current = signIn(12);
    logout.flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(authStore.getValidToken()).toBe(current);
  });

  it('clears this tab and warns when server logout cannot be confirmed', () => {
    signIn(11);
    service.logout();
    httpMock.expectOne('http://localhost:8080/api/auth/logout')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    expect(authStore.isAnonymous()).toBe(true);
    expect(TestBed.inject(ToastService).toasts()[0]?.title).toBe('Signed out locally');
  });

  it('ignores profile data from an older session of the same account', () => {
    signIn(11);
    service.getProfile().subscribe();
    const profile = httpMock.expectOne('http://localhost:8080/api/users/me');
    signIn(11);
    profile.flush({ success: true, data: { id: 11, firstName: 'Previous', role: 'ADMIN' } });
    expect(authStore.user()?.firstName).toBe('Alex');
    expect(authStore.user()?.role).toBe('CUSTOMER');
  });

  it('never restores a session from a late login after logout', () => {
    let failed = false;
    service.login({ email: 'user@example.com', password: 'testpassword' })
      .subscribe({ error: () => { failed = true; } });
    const login = httpMock.expectOne('http://localhost:8080/api/auth/login');
    service.logout();
    login.flush({ success: true, data: {
      userId: 11, email: 'user@example.com', role: 'CUSTOMER',
      token: makeToken(11, 'user@example.com', 'CUSTOMER'),
    } });
    expect(failed).toBe(true);
    expect(authStore.isAnonymous()).toBe(true);
  });
});
