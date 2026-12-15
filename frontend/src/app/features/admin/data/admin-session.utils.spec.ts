import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { ApiError, ApiErrorKind } from '../../../core/errors/api-error.model';
import {
  AdminSessionTracker,
  extractAdminErrorMessage,
  isAuthFailureError,
  isUncertainApiError,
} from './admin-session.utils';

function makeApiError(
  status: number,
  kind: ApiErrorKind,
  message: string,
  isNetworkError = false,
): ApiError {
  return new ApiError({
    kind,
    status,
    errorCode: null,
    message,
    fieldErrors: null,
    requestId: null,
    timestamp: null,
    path: null,
    isNetworkError,
  });
}

describe('admin-session.utils', () => {
  function setup(options?: {
    requireValidToken?: boolean;
    normalizeEmail?: boolean;
    initialUser?: AuthUser | null;
    token?: string | null;
  }) {
    const userSignal = signal<AuthUser | null>(
      options && 'initialUser' in options
        ? (options.initialUser ?? null)
        : {
            userId: 1,
            email: '  Ops.Admin@BREVIK.test ',
            firstName: 'Ops',
            lastName: 'Admin',
            role: 'ADMIN',
          },
    );
    const epochSignal = signal(1);
    const isAuthenticated = signal(userSignal() !== null);
    const isAdmin = signal(userSignal()?.role === 'ADMIN');
    let currentToken: string | null = options && 'token' in options ? (options.token ?? null) : 'jwt-1';

    const tracker = new AdminSessionTracker(
      {
        isAuthenticated,
        isAdmin,
        sessionEpoch: epochSignal,
        user: userSignal,
        getValidToken: () => currentToken,
      },
      {
        requireValidToken: options?.requireValidToken,
        normalizeEmail: options?.normalizeEmail,
      },
    );

    return {
      tracker,
      userSignal,
      epochSignal,
      isAuthenticated,
      isAdmin,
      setToken: (token: string | null) => {
        currentToken = token;
      },
    };
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('captures normalized email and rejects invalid tokens when requireValidToken is enabled', () => {
    const withToken = setup({ requireValidToken: true, normalizeEmail: true });
    const captured = withToken.tracker.captureAuthorizedSession();
    expect(captured).toEqual({
      epoch: 1,
      userId: 1,
      email: 'ops.admin@brevik.test',
    });
    expect(withToken.tracker.isSessionCurrent(captured!)).toBe(true);
    expect(withToken.tracker.isStaleSession(captured!)).toBe(false);

    withToken.setToken(null);
    expect(withToken.tracker.isAuthorizedAdmin()).toBe(false);
    expect(withToken.tracker.captureAuthorizedSession()).toBeNull();
    expect(withToken.tracker.isStaleSession(captured!)).toBe(true);
  });

  it('preserves exact email casing and works without token requirement when configured', () => {
    const noTokenReq = setup({
      requireValidToken: false,
      normalizeEmail: false,
      token: null,
      initialUser: {
        userId: 7,
        email: 'Ops@Brevik.Test',
        firstName: 'Ops',
        lastName: 'Lead',
        role: 'ADMIN',
      },
    });
    expect(noTokenReq.tracker.captureAuthorizedSession()).toEqual({
      epoch: 1,
      userId: 7,
      email: 'Ops@Brevik.Test',
    });
  });

  it('distinguishes unauthorized cleanup vs admin-to-admin switch vs epoch bumps in syncBoundary', () => {
    const onUnauthorized = vi.fn();
    const onSessionChanged = vi.fn();
    const { tracker, epochSignal, userSignal, isAuthenticated, isAdmin } = setup({
      normalizeEmail: true,
    });

    // Same boundary -> no callbacks
    tracker.syncBoundary({ onUnauthorized, onSessionChanged });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(onSessionChanged).not.toHaveBeenCalled();

    // Epoch bump -> onSessionChanged
    epochSignal.set(2);
    tracker.syncBoundary({ onUnauthorized, onSessionChanged });
    expect(onSessionChanged).toHaveBeenCalledTimes(1);

    // Admin-to-admin account switch -> onSessionChanged
    userSignal.set({
      userId: 2,
      email: 'admin2@brevik.test',
      firstName: 'Second',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    tracker.syncBoundary({ onUnauthorized, onSessionChanged });
    expect(onSessionChanged).toHaveBeenCalledTimes(2);

    // Downgrade to CUSTOMER -> onUnauthorized
    isAdmin.set(false);
    tracker.syncBoundary({ onUnauthorized, onSessionChanged });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    // Logout -> onUnauthorized
    isAuthenticated.set(false);
    tracker.syncBoundary({ onUnauthorized, onSessionChanged });
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
  });

  it('CR-03: syncBoundary fails closed when getValidToken becomes null despite stale auth/user flags', () => {
    const onUnauthorized = vi.fn();
    const onSessionChanged = vi.fn();
    const { tracker, setToken } = setup({ requireValidToken: true, normalizeEmail: true });

    const session = tracker.captureAuthorizedSession();
    expect(session).not.toBeNull();

    setToken(null);
    tracker.syncBoundary({ onUnauthorized, onSessionChanged });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(tracker.captureAuthorizedSession()).toBeNull();
    expect(tracker.isStaleSession(session!)).toBe(true);
  });

  it('marks destroyed sessions as stale immediately and classifies API/network errors accurately', () => {
    const { tracker, isAdmin } = setup();
    const captured = tracker.captureAuthorizedSession()!;

    isAdmin.set(false);
    expect(tracker.isStaleSession(captured)).toBe(true);

    isAdmin.set(true);
    tracker.markDestroyed();
    expect(tracker.isDestroyed).toBe(true);
    expect(tracker.isStaleSession(captured)).toBe(true);

    const definite = new Set([400, 404, 409, 422]);
    expect(isAuthFailureError(makeApiError(401, 'UNAUTHORIZED', 'Unauthorized'))).toBe(true);
    expect(isAuthFailureError(makeApiError(403, 'FORBIDDEN', 'Forbidden'))).toBe(true);
    expect(isAuthFailureError(makeApiError(409, 'VALIDATION', 'Conflict'))).toBe(false);

    expect(isUncertainApiError(makeApiError(503, 'GATEWAY', 'Gateway timeout'), definite)).toBe(true);
    expect(isUncertainApiError(makeApiError(0, 'NETWORK', 'Offline', true), definite)).toBe(true);
    expect(isUncertainApiError(makeApiError(409, 'VALIDATION', 'Conflict'), definite)).toBe(false);
    expect(isUncertainApiError(makeApiError(403, 'FORBIDDEN', 'Forbidden'), definite)).toBe(false);
    expect(isUncertainApiError(new Error('non-api failure'), definite)).toBe(true);

    expect(extractAdminErrorMessage(makeApiError(500, 'SERVER', 'Server failure'), 'Fallback')).toBe(
      'Server failure',
    );
    expect(extractAdminErrorMessage(makeApiError(500, 'SERVER', '   '), 'Fallback')).toBe('Fallback');
    expect(extractAdminErrorMessage(new Error('Boom'), 'Fallback')).toBe('Boom');
    expect(extractAdminErrorMessage('unknown', 'Fallback')).toBe('Fallback');
  });
});
