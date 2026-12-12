import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideApiGatewayConfig } from '../config/api.config';
import { AuthResponse, UserProfile } from './auth.model';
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
        provideHttpClient(),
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

  it('registers via /api/auth/register, loads & updates profile via /api/users/me, and performs local-only logout', () => {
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
    httpMock.expectNone(() => true);
    expect(authStore.isAnonymous()).toBe(true);
  });
});
