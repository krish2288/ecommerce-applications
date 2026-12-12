import { HttpClient, HttpHeaders, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthStore } from '../auth/auth.store';
import { provideApiGatewayConfig } from '../config/api.config';
import { authInterceptor } from './auth.interceptor';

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

describe('authInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let authStore: AuthStore;
  let validToken: string;

  beforeEach(() => {
    globalThis.sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideApiGatewayConfig({ baseUrl: 'http://localhost:8080', apiPrefix: '/api' }),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
      ],
    });

    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    authStore = TestBed.inject(AuthStore);
    validToken = makeToken(12, 'user@brevik.test', 'CUSTOMER');

    authStore.setAuthenticatedSession({
      token: validToken,
      type: 'Bearer',
      userId: 12,
      email: 'user@brevik.test',
      firstName: 'Tara',
      lastName: 'Sen',
      role: 'CUSTOMER',
    });
  });

  afterEach(() => {
    httpMock.verify();
    globalThis.sessionStorage.clear();
  });

  it('attaches Authorization Bearer header for trusted API requests while preserving custom headers', () => {
    http
      .post(
        'http://localhost:8080/api/orders',
        { shippingAddress: '221B Baker St' },
        { headers: new HttpHeaders({ 'Idempotency-Key': 'idem-key-123' }) },
      )
      .subscribe();

    const req = httpMock.expectOne('http://localhost:8080/api/orders');
    expect(req.request.headers.get('Authorization')).toBe(`Bearer ${validToken}`);
    expect(req.request.headers.get('Idempotency-Key')).toBe('idem-key-123');
    req.flush({ success: true });
  });

  it('skips Authorization header on public /api/auth/login and /api/auth/register endpoints', () => {
    http.post('http://localhost:8080/api/auth/login', { email: 'a@b.com', password: 'x' }).subscribe();
    const loginReq = httpMock.expectOne('http://localhost:8080/api/auth/login');
    expect(loginReq.request.headers.has('Authorization')).toBe(false);
    loginReq.flush({ success: true });

    http.post('http://localhost:8080/api/auth/register', { email: 'a@b.com', password: 'x' }).subscribe();
    const registerReq = httpMock.expectOne('http://localhost:8080/api/auth/register');
    expect(registerReq.request.headers.has('Authorization')).toBe(false);
    registerReq.flush({ success: true });
  });

  it('never leaks Authorization tokens to external origins or non-/api URLs', () => {
    http.get('https://cdn.example.com/assets/image.png').subscribe();
    const externalReq = httpMock.expectOne('https://cdn.example.com/assets/image.png');
    expect(externalReq.request.headers.has('Authorization')).toBe(false);
    externalReq.flush('ok');

    http.get('http://localhost:8080/actuator/health').subscribe();
    const nonApiReq = httpMock.expectOne('http://localhost:8080/actuator/health');
    expect(nonApiReq.request.headers.has('Authorization')).toBe(false);
    nonApiReq.flush('ok');
  });
});
