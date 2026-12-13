import { computed, inject, Injectable, signal } from '@angular/core';
import {
  AuthResponse,
  AuthStatus,
  AuthUser,
  normalizeUserRole,
  UserProfile,
} from './auth.model';
import { isTokenExpired, parseJwtClaims } from './token-expiry';
import { TokenStorage } from './token-storage';

export type SessionEndReason = 'logout' | 'expired' | null;

/**
 * Single source of truth for zoneless Signals-based authentication state.
 * Distinguishes `'initializing'`, `'anonymous'`, and `'authenticated'` states
 * and tracks monotonically increasing `sessionEpoch` to prevent stale in-flight
 * responses from invalidating a newer login session.
 */
@Injectable({ providedIn: 'root' })
export class AuthStore {
  private readonly tokenStorage = inject(TokenStorage);

  private readonly _status = signal<AuthStatus>('initializing');
  private readonly _token = signal<string | null>(null);
  private readonly _user = signal<AuthUser | null>(null);
  private readonly _sessionEpoch = signal(0);
  private readonly _sessionEndReason = signal<SessionEndReason>(null);

  readonly status = this._status.asReadonly();
  readonly user = this._user.asReadonly();
  readonly sessionEpoch = this._sessionEpoch.asReadonly();
  readonly sessionEndReason = this._sessionEndReason.asReadonly();
  readonly role = computed(() => this._user()?.role ?? null);
  readonly isInitializing = computed(() => this._status() === 'initializing');
  readonly isAnonymous = computed(() => this._status() === 'anonymous');
  readonly isAuthenticated = computed(
    () => this._status() === 'authenticated' && this._user() !== null && this._token() !== null,
  );
  readonly isAdmin = computed(() => this.isAuthenticated() && this.role() === 'ADMIN');

  initializeSession(): void {
    const persisted = this.tokenStorage.load();
    if (!persisted) {
      this._token.set(null);
      this._user.set(null);
      this._sessionEndReason.set(null);
      this._status.set('anonymous');
      return;
    }

    this._token.set(persisted.token);
    this._user.set(persisted.user);
    this._sessionEndReason.set(null);
    this._status.set('authenticated');
  }

  setAuthenticatedSession(response: AuthResponse): boolean {
    const token = typeof response.token === 'string' ? response.token.trim() : '';
    const claims = parseJwtClaims(token);
    const responseRole = normalizeUserRole(response.role);

    if (
      !token ||
      !claims ||
      isTokenExpired(token) ||
      !Number.isSafeInteger(response.userId) ||
      response.userId <= 0 ||
      String(response.userId) !== claims.sub ||
      (responseRole !== null && responseRole !== claims.role)
    ) {
      this.clearSessionState();
      return false;
    }

    const user: AuthUser = {
      userId: response.userId,
      email: response.email || claims.email,
      firstName: response.firstName,
      lastName: response.lastName,
      role: claims.role,
    };

    this._sessionEpoch.update((n) => n + 1);
    this._token.set(token);
    this._user.set(user);
    this._sessionEndReason.set(null);
    this._status.set('authenticated');
    this.tokenStorage.save({ token, user });
    return true;
  }

  updateUserProfile(profile: UserProfile): void {
    const token = this._token();
    const current = this._user();
    if (this._status() !== 'authenticated' || !token || !current) {
      return;
    }
    if (profile.id !== current.userId) {
      return;
    }

    const updatedRole = normalizeUserRole(profile.role) ?? current.role;
    const updatedUser: AuthUser = {
      userId: profile.id,
      email: profile.email,
      firstName: profile.firstName,
      lastName: profile.lastName,
      role: updatedRole,
      phone: profile.phone,
      status: profile.status,
    };

    this._user.set(updatedUser);
    this.tokenStorage.save({ token, user: updatedUser });
  }

  /**
   * Clears local client authentication state on explicit user logout.
   * Never deletes server-backed shopping cart state.
   */
  logout(): void {
    this.clearSessionState('logout');
  }

  /**
   * Expires the active session only if no newer login occurred while the failing
   * request was in flight.
   */
  expireSessionIfEpochMatches(capturedEpoch: number): boolean {
    if (this._status() !== 'authenticated' || this._sessionEpoch() !== capturedEpoch) {
      return false;
    }
    this.clearSessionState('expired');
    return true;
  }

  /**
   * Returns an active non-expired token for outbound Gateway requests, or clears
   * local session state cleanly if the token has crossed its expiry window.
   */
  getValidToken(nowMs: number = Date.now()): string | null {
    if (this._status() !== 'authenticated') {
      return null;
    }
    const token = this._token();
    if (!token || isTokenExpired(token, nowMs)) {
      this.clearSessionState('expired');
      return null;
    }
    return token;
  }

  private clearSessionState(reason: SessionEndReason = null): void {
    this._sessionEpoch.update((n) => n + 1);
    this._token.set(null);
    this._user.set(null);
    this._sessionEndReason.set(reason);
    this.tokenStorage.clear();
    this._status.set('anonymous');
  }
}
