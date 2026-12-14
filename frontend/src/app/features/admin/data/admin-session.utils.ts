import { Signal } from '@angular/core';
import { AuthUser } from '../../../core/auth/auth.model';
import { ApiError } from '../../../core/errors/api-error.model';

export interface CapturedAdminSession {
  readonly epoch: number;
  readonly userId: number;
  readonly email: string;
}

export interface AdminAuthSlice {
  readonly isAuthenticated: Signal<boolean>;
  readonly isAdmin: Signal<boolean>;
  readonly sessionEpoch: Signal<number>;
  readonly user: Signal<AuthUser | null>;
  readonly getValidToken?: () => string | null;
}

export interface AdminSessionTrackerOptions {
  readonly requireValidToken?: boolean;
  readonly normalizeEmail?: boolean;
}

export function isAuthFailureError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

export function isUncertainApiError(
  err: unknown,
  definiteRejections: ReadonlySet<number>,
): boolean {
  if (!(err instanceof ApiError)) {
    return true;
  }
  if (err.isNetworkError || err.status === 0 || err.status === 408) {
    return true;
  }
  if (definiteRejections.has(err.status) || isAuthFailureError(err)) {
    return false;
  }
  return err.status >= 500 || err.kind === 'NETWORK' || err.kind === 'GATEWAY' || err.kind === 'SERVER';
}

export function extractAdminErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.message.trim().length > 0) {
    return err.message;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

/**
 * Stateful per-store composition helper that tracks administrator session boundaries
 * (`sessionEpoch`, `userId`, `email`, and optional token validity) without inheritance.
 */
export class AdminSessionTracker {
  private readonly requireValidToken: boolean;
  private readonly normalizeEmail: boolean;
  private lastBoundaryKey: string | null = null;
  private destroyed = false;

  constructor(
    private readonly authStore: AdminAuthSlice,
    options?: AdminSessionTrackerOptions,
  ) {
    this.requireValidToken = options?.requireValidToken ?? false;
    this.normalizeEmail = options?.normalizeEmail ?? true;
    const initial = this.captureIdentity();
    if (initial) {
      this.lastBoundaryKey = this.formatKey(initial);
    }
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  markDestroyed(): void {
    this.destroyed = true;
  }

  isAuthorizedAdmin(): boolean {
    if (!this.authStore.isAuthenticated() || !this.authStore.isAdmin()) {
      return false;
    }
    if (
      this.requireValidToken &&
      typeof this.authStore.getValidToken === 'function' &&
      this.authStore.getValidToken() === null
    ) {
      return false;
    }
    const user = this.authStore.user();
    if (!user || !Number.isSafeInteger(user.userId) || user.userId < 1) {
      return false;
    }
    return this.resolveEmail(user.email) !== null;
  }

  captureAuthorizedSession(): CapturedAdminSession | null {
    if (!this.isAuthorizedAdmin()) {
      return null;
    }
    return this.captureIdentity();
  }

  isSessionCurrent(session: CapturedAdminSession): boolean {
    if (this.destroyed || !this.isAuthorizedAdmin()) {
      return false;
    }
    const current = this.captureIdentity();
    return (
      current !== null &&
      current.epoch === session.epoch &&
      current.userId === session.userId &&
      current.email === session.email
    );
  }

  isStaleSession(session: CapturedAdminSession): boolean {
    return !this.isSessionCurrent(session);
  }

  syncBoundary(handlers: {
    readonly onUnauthorized: () => void;
    readonly onSessionChanged: () => void;
  }): void {
    const current = this.captureIdentity();
    if (!current) {
      this.lastBoundaryKey = null;
      handlers.onUnauthorized();
      return;
    }
    const key = this.formatKey(current);
    if (this.lastBoundaryKey !== null && this.lastBoundaryKey !== key) {
      handlers.onSessionChanged();
    }
    this.lastBoundaryKey = key;
  }

  private captureIdentity(): CapturedAdminSession | null {
    if (!this.authStore.isAuthenticated() || !this.authStore.isAdmin()) {
      return null;
    }
    const user = this.authStore.user();
    if (!user || !Number.isSafeInteger(user.userId) || user.userId < 1) {
      return null;
    }
    const email = this.resolveEmail(user.email);
    if (email === null) {
      return null;
    }
    return {
      epoch: this.authStore.sessionEpoch(),
      userId: user.userId,
      email,
    };
  }

  private resolveEmail(rawEmail: string | undefined | null): string | null {
    if (typeof rawEmail !== 'string') {
      return null;
    }
    if (!this.normalizeEmail) {
      return rawEmail;
    }
    const normalized = rawEmail.trim().toLowerCase();
    return normalized.length > 0 ? normalized : null;
  }

  private formatKey(session: CapturedAdminSession): string {
    return `${session.epoch}:${session.userId}:${session.email}`;
  }
}
