import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  NotificationIndicatorStatus,
  NotificationUnreadCountDto,
} from './notification.model';

/**
 * Auth-aware store driving the header unread-notification badge via `GET /api/notifications/unread-count`.
 * Guards every response with `sessionEpoch` and `userId` checks and clears state on logout.
 */
@Injectable({ providedIn: 'root' })
export class NotificationIndicatorStore {
  private readonly api = inject(ApiClient);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _unreadCount = signal<number | null>(null);
  private readonly _status = signal<NotificationIndicatorStatus>('idle');
  private readonly _errorMessage = signal<string | null>(null);

  private activeRequest: Subscription | null = null;
  private lastSyncedEpoch: number | null = null;

  readonly unreadCount = this._unreadCount.asReadonly();
  readonly status = this._status.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');
  readonly hasUnread = computed(() => (this._unreadCount() ?? 0) > 0);

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();

      untracked(() => {
        if (!authenticated) {
          this.resetLocalState();
          return;
        }
        if (this.lastSyncedEpoch !== epoch) {
          this.lastSyncedEpoch = epoch;
          this.refresh();
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.activeRequest?.unsubscribe();
      this.activeRequest = null;
    });
  }

  refresh(): void {
    if (!this.authStore.isAuthenticated()) {
      this.resetLocalState();
      return;
    }

    const requestEpoch = this.authStore.sessionEpoch();
    const expectedUserId = this.authStore.user()?.userId;
    if (expectedUserId === undefined) {
      this.resetLocalState();
      return;
    }

    this.activeRequest?.unsubscribe();
    this._status.set('loading');
    this._errorMessage.set(null);

    this.activeRequest = this.api
      .get<NotificationUnreadCountDto>('/notifications/unread-count')
      .subscribe({
        next: (res) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          const raw = res.data?.count;
          const sanitized =
            typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.trunc(raw)) : 0;
          this._unreadCount.set(sanitized);
          this._status.set('loaded');
        },
        error: (err: unknown) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          const message =
            err instanceof ApiError ? err.message : 'Unable to check unread notifications.';
          this._errorMessage.set(message);
          this._status.set('error');
        },
      });
  }

  private isStaleSession(requestEpoch: number, expectedUserId: number): boolean {
    return (
      this.authStore.sessionEpoch() !== requestEpoch ||
      !this.authStore.isAuthenticated() ||
      this.authStore.user()?.userId !== expectedUserId
    );
  }

  private resetLocalState(): void {
    this.activeRequest?.unsubscribe();
    this.activeRequest = null;
    this.lastSyncedEpoch = null;
    this._unreadCount.set(null);
    this._status.set('idle');
    this._errorMessage.set(null);
  }
}
