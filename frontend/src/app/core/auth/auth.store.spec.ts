import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthResponse } from './auth.model';
import { AuthStore } from './auth.store';
import { TokenStorage } from './token-storage';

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
  const header = encodeBase64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const payload = encodeBase64Url(JSON.stringify({ sub: String(userId), email, role, exp }));
  return `${header}.${payload}.test-sig`;
}

describe('AuthStore', () => {
  let store: AuthStore;
  let tokenStorage: TokenStorage;

  beforeEach(() => {
    globalThis.sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    store = TestBed.inject(AuthStore);
    tokenStorage = TestBed.inject(TokenStorage);
  });

  afterEach(() => {
    globalThis.sessionStorage.clear();
  });

  it('starts in initializing state and transitions cleanly to anonymous when storage is empty', () => {
    expect(store.status()).toBe('initializing');
    expect(store.isInitializing()).toBe(true);
    expect(store.isAuthenticated()).toBe(false);

    store.initializeSession();

    expect(store.status()).toBe('anonymous');
    expect(store.isAnonymous()).toBe(true);
    expect(store.user()).toBeNull();
    expect(store.role()).toBeNull();
  });

  it('sets authenticated state, updates profile safely, and increments sessionEpoch across logins', () => {
    const authResponse: AuthResponse = {
      token: makeToken(101, 'admin@brevik.test', 'ADMIN'),
      type: 'Bearer',
      userId: 101,
      email: 'admin@brevik.test',
      firstName: 'Kiran',
      lastName: 'Mehta',
      role: 'ADMIN',
    };

    const initialEpoch = store.sessionEpoch();
    expect(store.setAuthenticatedSession(authResponse)).toBe(true);
    expect(store.status()).toBe('authenticated');
    expect(store.isAuthenticated()).toBe(true);
    expect(store.isAdmin()).toBe(true);
    expect(store.sessionEpoch()).toBe(initialEpoch + 1);
    expect(tokenStorage.load()?.user.email).toBe('admin@brevik.test');

    store.updateUserProfile({
      id: 101,
      email: 'admin@brevik.test',
      firstName: 'Kiran',
      lastName: 'Mehta-Updated',
      phone: '555-0100',
      role: 'ADMIN',
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00Z',
    });

    expect(store.user()?.lastName).toBe('Mehta-Updated');
    expect(tokenStorage.load()?.user.lastName).toBe('Mehta-Updated');
  });

  it('guards against stale session expiration from an earlier epoch', () => {
    const firstResponse: AuthResponse = {
      token: makeToken(10, 'one@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 10,
      email: 'one@brevik.test',
      firstName: 'User',
      lastName: 'One',
      role: 'CUSTOMER',
    };
    store.setAuthenticatedSession(firstResponse);
    const oldEpoch = store.sessionEpoch();

    const secondResponse: AuthResponse = {
      token: makeToken(20, 'two@brevik.test', 'CUSTOMER'),
      type: 'Bearer',
      userId: 20,
      email: 'two@brevik.test',
      firstName: 'User',
      lastName: 'Two',
      role: 'CUSTOMER',
    };
    store.setAuthenticatedSession(secondResponse);
    const currentEpoch = store.sessionEpoch();

    expect(store.expireSessionIfEpochMatches(oldEpoch)).toBe(false);
    expect(store.isAuthenticated()).toBe(true);
    expect(store.user()?.userId).toBe(20);

    expect(store.expireSessionIfEpochMatches(currentEpoch)).toBe(true);
    expect(store.isAnonymous()).toBe(true);
    expect(store.sessionEndReason()).toBe('expired');
    expect(tokenStorage.load()).toBeNull();
  });

  it('rejects expired or mismatched auth responses and clears stale state on token expiry check', () => {
    expect(
      store.setAuthenticatedSession({
        token: makeToken(5, 'bad@brevik.test', 'CUSTOMER', -120),
        type: 'Bearer',
        userId: 5,
        email: 'bad@brevik.test',
        firstName: 'Bad',
        lastName: 'Token',
        role: 'CUSTOMER',
      }),
    ).toBe(false);
    expect(store.isAnonymous()).toBe(true);

    const shortLivedToken = makeToken(5, 'buyer@brevik.test', 'CUSTOMER', 30);
    store.setAuthenticatedSession({
      token: shortLivedToken,
      type: 'Bearer',
      userId: 5,
      email: 'buyer@brevik.test',
      firstName: 'Buyer',
      lastName: 'User',
      role: 'CUSTOMER',
    });

    expect(store.getValidToken(Date.now())).toBe(shortLivedToken);
    expect(store.getValidToken(Date.now() + 120_000)).toBeNull();
    expect(store.isAnonymous()).toBe(true);
    expect(store.sessionEndReason()).toBe('expired');

    store.setAuthenticatedSession({
      token: shortLivedToken,
      type: 'Bearer',
      userId: 5,
      email: 'buyer@brevik.test',
      firstName: 'Buyer',
      lastName: 'User',
      role: 'CUSTOMER',
    });
    expect(store.sessionEndReason()).toBeNull();
    store.logout();
    expect(store.sessionEndReason()).toBe('logout');
  });
});
