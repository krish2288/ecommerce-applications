import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { ApiError } from '../../../core/errors/api-error.model';
import { CategoryDto, CategoryLoadStatus } from './category.model';

/**
 * Shared public catalog category store backed by `GET /api/categories` via the API Gateway.
 * Keeps navigation and mobile drawers synchronized from a single load without duplicating requests.
 */
@Injectable({ providedIn: 'root' })
export class CategoryStore {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _categories = signal<readonly CategoryDto[]>([]);
  private readonly _status = signal<CategoryLoadStatus>('idle');
  private readonly _errorMessage = signal<string | null>(null);

  private activeRequest: Subscription | null = null;

  readonly categories = this._categories.asReadonly();
  readonly status = this._status.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');
  readonly activeCategories = computed(() =>
    this._categories().filter(
      (cat) => !cat.status || cat.status.toUpperCase() === 'ACTIVE',
    ),
  );

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.activeRequest?.unsubscribe();
      this.activeRequest = null;
    });
  }

  loadCategories(force = false): void {
    if (this._status() === 'loading') {
      return;
    }
    if (!force && this._status() === 'loaded') {
      return;
    }

    this.activeRequest?.unsubscribe();
    this._status.set('loading');
    this._errorMessage.set(null);

    this.activeRequest = this.api.get<readonly CategoryDto[]>('/categories').subscribe({
      next: (res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        this._categories.set(list);
        this._status.set('loaded');
      },
      error: (err: unknown) => {
        const message =
          err instanceof ApiError
            ? err.message
            : 'Unable to load storefront categories right now.';
        this._errorMessage.set(message);
        this._status.set('error');
      },
    });
  }

  /**
   * Synchronizes the shared storefront/catalog category cache after an authoritative
   * admin category mutation without introducing background polling.
   */
  syncLoadedCategories(list: readonly CategoryDto[]): void {
    this.activeRequest?.unsubscribe();
    this.activeRequest = null;
    this._categories.set([...list]);
    this._errorMessage.set(null);
    this._status.set('loaded');
  }

  /** Marks cached storefront categories stale so the next navigation reloads fresh data. */
  invalidate(): void {
    if (this._status() === 'loaded') {
      this._status.set('idle');
    }
  }
}
