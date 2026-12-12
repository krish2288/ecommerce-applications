import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { Subscription } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CartDto, CartPreviewStatus } from './cart.model';

/**
 * Auth-aware read-only cart preview store backed by `GET /api/cart`.
 * Enforces `sessionEpoch` & `userId` checks and clears local state on logout
 * without issuing server-side `DELETE /api/cart` mutations.
 */
@Injectable({ providedIn: 'root' })
export class CartPreviewStore {
  private readonly api = inject(ApiClient);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _cart = signal<CartDto | null>(null);
  private readonly _status = signal<CartPreviewStatus>('idle');
  private readonly _errorMessage = signal<string | null>(null);

  private activeRequest: Subscription | null = null;
  private lastSyncedEpoch: number | null = null;

  readonly cart = this._cart.asReadonly();
  readonly status = this._status.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');
  readonly items = computed(() => this._cart()?.items ?? []);
  readonly totalItems = computed(() => {
    const cart = this._cart();
    if (!cart) {
      return null;
    }
    return Number.isFinite(cart.totalItems)
      ? Math.max(0, Math.trunc(cart.totalItems))
      : cart.items.reduce((sum, item) => sum + item.quantity, 0);
  });
  readonly subtotal = computed(() => this._cart()?.subtotal ?? 0);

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

    this.activeRequest = this.api.get<CartDto>('/cart').subscribe({
      next: (res) => {
        if (this.isStaleSession(requestEpoch, expectedUserId)) {
          return;
        }
        const data = res.data;
        if (!data) {
          this._cart.set(null);
          this._status.set('loaded');
          return;
        }
        this._cart.set({
          ...data,
          items: Array.isArray(data.items) ? data.items : [],
        });
        this._status.set('loaded');
      },
      error: (err: unknown) => {
        if (this.isStaleSession(requestEpoch, expectedUserId)) {
          return;
        }
        const message =
          err instanceof ApiError ? err.message : 'Unable to load your shopping bag right now.';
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
    this._cart.set(null);
    this._status.set('idle');
    this._errorMessage.set(null);
  }
}
