import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PersistedAuthSession, TokenStorage } from './token-storage';

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function makeFutureToken(userId: number, email: string, role: 'CUSTOMER' | 'ADMIN', expOffsetSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + expOffsetSeconds;
  const header = encodeBase64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const payload = encodeBase64Url(JSON.stringify({ sub: String(userId), email, role, exp, iat: exp - 3600 }));
  return `${header}.${payload}.test-sig`;
}

describe('TokenStorage', () => {
  let tokenStorage: TokenStorage;

  beforeEach(() => {
    globalThis.sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    tokenStorage = TestBed.inject(TokenStorage);
  });

  afterEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('saves and restores a valid customer session without leaking extra fields', () => {
    const token = makeFutureToken(15, 'customer@example.com', 'CUSTOMER');
    const session: PersistedAuthSession = {
      token,
      user: {
        userId: 15,
        email: 'customer@example.com',
        firstName: 'Asha',
        lastName: 'Rao',
        role: 'CUSTOMER',
        phone: '+91-9000000000',
        status: 'ACTIVE',
      },
    };

    expect(tokenStorage.save(session)).toBe(true);
    expect(tokenStorage.load()).toEqual(session);
    expect(globalThis.localStorage.getItem('brevik.auth.session.v1')).toBeNull();
  });

  it('clears and returns null on corrupted JSON, expired tokens, or mismatched claims', () => {
    globalThis.sessionStorage.setItem('brevik.auth.session.v1', '{broken-json');
    expect(tokenStorage.load()).toBeNull();
    expect(globalThis.sessionStorage.getItem('brevik.auth.session.v1')).toBeNull();

    const expiredToken = makeFutureToken(15, 'customer@example.com', 'CUSTOMER', -60);
    globalThis.sessionStorage.setItem(
      'brevik.auth.session.v1',
      JSON.stringify({
        token: expiredToken,
        user: {
          userId: 15,
          email: 'customer@example.com',
          firstName: 'Asha',
          lastName: 'Rao',
          role: 'CUSTOMER',
        },
      }),
    );
    expect(tokenStorage.load()).toBeNull();
    expect(globalThis.sessionStorage.getItem('brevik.auth.session.v1')).toBeNull();

    const validToken = makeFutureToken(15, 'customer@example.com', 'CUSTOMER');
    globalThis.sessionStorage.setItem(
      'brevik.auth.session.v1',
      JSON.stringify({
        token: validToken,
        user: {
          userId: 15,
          email: 'customer@example.com',
          firstName: 'Asha',
          lastName: 'Rao',
          role: 'ADMIN',
        },
      }),
    );
    expect(tokenStorage.load()).toBeNull();
    expect(globalThis.sessionStorage.getItem('brevik.auth.session.v1')).toBeNull();
  });
});
