import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { EMPTY, Observable, Subscription, finalize, tap } from 'rxjs';
import { UpdateProfileRequest, UserProfile } from '../../../core/auth/auth.model';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';

export type ProfileLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * Auth-aware store managing `GET /api/users/me` and `PUT /api/users/me` state.
 * Resets immediately on logout or session epoch change and protects against
 * stale out-of-order responses overwriting a newer session.
 */
@Injectable({ providedIn: 'root' })
export class ProfileStore {
  private readonly authService = inject(AuthService);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _profile = signal<UserProfile | null>(null);
  private readonly _status = signal<ProfileLoadStatus>('idle');
  private readonly _saving = signal(false);
  private readonly _loadError = signal<string | null>(null);
  private readonly _saveError = signal<string | null>(null);
  private readonly _fieldErrors = signal<Readonly<Record<string, string>>>({});

  private activeLoadSub: Subscription | null = null;
  private activeSaveSub: Subscription | null = null;
  private syncedEpoch: number | null = null;

  readonly profile = this._profile.asReadonly();
  readonly status = this._status.asReadonly();
  readonly saving = this._saving.asReadonly();
  readonly loadError = this._loadError.asReadonly();
  readonly saveError = this._saveError.asReadonly();
  readonly fieldErrors = this._fieldErrors.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();

      untracked(() => {
        if (!authenticated) {
          this.resetLocalState();
          return;
        }
        if (this.syncedEpoch !== null && this.syncedEpoch !== epoch) {
          this.resetLocalState();
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.activeLoadSub?.unsubscribe();
      this.activeSaveSub?.unsubscribe();
      this.activeLoadSub = null;
      this.activeSaveSub = null;
    });
  }

  loadProfile(force = false): void {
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

    if (
      !force &&
      this.syncedEpoch === requestEpoch &&
      (this._status() === 'loading' || this._status() === 'loaded')
    ) {
      return;
    }

    this.activeLoadSub?.unsubscribe();
    this.syncedEpoch = requestEpoch;
    this._status.set('loading');
    this._loadError.set(null);

    this.activeLoadSub = this.authService.getProfile().subscribe({
      next: (userProfile) => {
        if (this.isStaleSession(requestEpoch, expectedUserId)) {
          return;
        }
        this._profile.set(userProfile);
        this._status.set('loaded');
      },
      error: (err: unknown) => {
        if (this.isStaleSession(requestEpoch, expectedUserId)) {
          return;
        }
        const message =
          err instanceof ApiError
            ? err.message
            : 'Unable to load customer profile details.';
        this._loadError.set(message);
        this._status.set('error');
      },
    });
  }

  updateProfile(request: UpdateProfileRequest): Observable<UserProfile> {
    if (!this.authStore.isAuthenticated() || this._saving()) {
      return EMPTY;
    }

    const requestEpoch = this.authStore.sessionEpoch();
    const expectedUserId = this.authStore.user()?.userId;
    if (expectedUserId === undefined) {
      return EMPTY;
    }

    this._saving.set(true);
    this._saveError.set(null);
    this._fieldErrors.set({});

    return this.authService.updateProfile(request).pipe(
      tap({
        next: (updated) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          this._profile.set(updated);
          this._status.set('loaded');
        },
        error: (err: unknown) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          if (err instanceof ApiError) {
            if (err.fieldErrors) {
              this._fieldErrors.set(err.fieldErrors);
            }
            this._saveError.set(err.message);
            return;
          }
          this._saveError.set('Unable to update profile details right now.');
        },
      }),
      finalize(() => {
        this._saving.set(false);
      }),
    );
  }

  clearSaveErrors(): void {
    if (this._saveError() !== null) {
      this._saveError.set(null);
    }
    if (Object.keys(this._fieldErrors()).length > 0) {
      this._fieldErrors.set({});
    }
  }

  private isStaleSession(requestEpoch: number, expectedUserId: number): boolean {
    return (
      this.authStore.sessionEpoch() !== requestEpoch ||
      !this.authStore.isAuthenticated() ||
      this.authStore.user()?.userId !== expectedUserId
    );
  }

  private resetLocalState(): void {
    this.activeLoadSub?.unsubscribe();
    this.activeSaveSub?.unsubscribe();
    this.activeLoadSub = null;
    this.activeSaveSub = null;
    this.syncedEpoch = null;
    this._profile.set(null);
    this._status.set('idle');
    this._saving.set(false);
    this._loadError.set(null);
    this._saveError.set(null);
    this._fieldErrors.set({});
  }
}
