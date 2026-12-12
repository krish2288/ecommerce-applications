import { inject, Injectable } from '@angular/core';
import { SafeStorage } from '../utils/safe-storage';
import { AuthUser, normalizeUserRole } from './auth.model';
import { isTokenExpired, parseJwtClaims } from './token-expiry';

const SESSION_STORAGE_KEY = 'brevik.auth.session.v1';

export interface PersistedAuthSession {
  readonly token: string;
  readonly user: AuthUser;
}

/**
 * Stores bearer-token session metadata in memory-synced `sessionStorage` for browser reload
 * recovery, while isolating corruption and storage-access errors.
 *
 * Security limitation: the current Spring Cloud Gateway / User Service backend issues bearer
 * JWTs in response JSON rather than `HttpOnly` cookies, so `sessionStorage` remains readable
 * to same-origin scripts if an XSS vulnerability occurs. Keeping tokens out of `localStorage`,
 * disabling password persistence, prohibiting raw token logging, and enforcing strict Angular
 * template sanitization mitigate exposure until backend `HttpOnly` cookie sessions are added.
 */
@Injectable({ providedIn: 'root' })
export class TokenStorage {
  private readonly storage = inject(SafeStorage);

  load(): PersistedAuthSession | null {
    const raw = this.storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.clear();
      return null;
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      this.clear();
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const token = typeof record['token'] === 'string' ? record['token'].trim() : '';
    const rawUser = record['user'];
    if (!token || typeof rawUser !== 'object' || rawUser === null || Array.isArray(rawUser)) {
      this.clear();
      return null;
    }

    const claims = parseJwtClaims(token);
    if (!claims || isTokenExpired(token)) {
      this.clear();
      return null;
    }

    const u = rawUser as Record<string, unknown>;
    const userId = u['userId'];
    const email = typeof u['email'] === 'string' ? u['email'].trim() : '';
    const firstName = typeof u['firstName'] === 'string' ? u['firstName'] : '';
    const lastName = typeof u['lastName'] === 'string' ? u['lastName'] : '';
    const storedRole = normalizeUserRole(typeof u['role'] === 'string' ? u['role'] : null);

    if (
      typeof userId !== 'number' ||
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      String(userId) !== claims.sub ||
      email === '' ||
      storedRole === null ||
      storedRole !== claims.role
    ) {
      this.clear();
      return null;
    }

    return {
      token,
      user: {
        userId,
        email,
        firstName,
        lastName,
        role: claims.role,
        phone: typeof u['phone'] === 'string' || u['phone'] === null ? u['phone'] : undefined,
        status: typeof u['status'] === 'string' ? u['status'] : undefined,
      },
    };
  }

  save(session: PersistedAuthSession): boolean {
    const safePayload: PersistedAuthSession = {
      token: session.token,
      user: {
        userId: session.user.userId,
        email: session.user.email,
        firstName: session.user.firstName,
        lastName: session.user.lastName,
        role: session.user.role,
        ...(session.user.phone !== undefined ? { phone: session.user.phone } : {}),
        ...(session.user.status !== undefined ? { status: session.user.status } : {}),
      },
    };
    return this.storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(safePayload));
  }

  clear(): void {
    this.storage.removeItem(SESSION_STORAGE_KEY);
  }
}
