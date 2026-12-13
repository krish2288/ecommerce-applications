import { computed, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, map, of, Subject, switchMap } from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { ApiError } from '../../../core/errors/api-error.model';
import { CatalogLoadStatus } from '../../home/data/home-catalog.store';
import { CatalogApiService } from './catalog-api.service';
import { CatalogQuery, CatalogSearchQuery } from './catalog-query.model';
import {
  catalogQuerySignature,
  hasActiveCatalogFilters,
  searchQuerySignature,
} from './catalog-query.utils';
import { ProductDto } from './product.model';

type CatalogRequestDescriptor =
  | {
      readonly kind: 'catalog';
      readonly query: CatalogQuery;
      readonly signature: string;
    }
  | {
      readonly kind: 'search';
      readonly query: CatalogSearchQuery;
      readonly signature: string;
    };

type CatalogFetchOutcome =
  | { readonly ok: true; readonly descriptor: CatalogRequestDescriptor; readonly page: PageResponse<ProductDto> }
  | { readonly ok: false; readonly descriptor: CatalogRequestDescriptor; readonly message: string };

/**
 * Cancellation-safe, component-scoped store driving `/catalog` and `/catalog/search`.
 * Isolates catalog discovery state cleanly from homepage `HomeCatalogStore`.
 */
@Injectable()
export class CatalogStore {
  private readonly catalogApi = inject(CatalogApiService);
  private readonly requests$ = new Subject<CatalogRequestDescriptor>();

  private readonly _status = signal<CatalogLoadStatus>('idle');
  private readonly _items = signal<readonly ProductDto[]>([]);
  private readonly _page = signal<PageResponse<ProductDto> | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _activeSignature = signal<string | null>(null);
  private lastDescriptor: CatalogRequestDescriptor | null = null;

  readonly status = this._status.asReadonly();
  readonly items = this._items.asReadonly();
  readonly page = this._page.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');
  readonly totalElements = computed(() => this._page()?.totalElements ?? 0);
  readonly totalPages = computed(() => this._page()?.totalPages ?? 0);
  readonly pageNumber = computed(() => this._page()?.number ?? 0);
  readonly pageSize = computed(() => this._page()?.size ?? 12);

  readonly outOfRangeTargetPage = computed<number | null>(() => {
    if (this._status() !== 'loaded') {
      return null;
    }
    const meta = this._page();
    if (!meta || meta.totalPages <= 0 || meta.totalElements <= 0) {
      return null;
    }
    if (meta.number >= meta.totalPages) {
      return meta.totalPages - 1;
    }
    return null;
  });

  constructor() {
    this.requests$
      .pipe(
        switchMap((descriptor) => {
          const request$ =
            descriptor.kind === 'catalog'
              ? hasActiveCatalogFilters(descriptor.query)
                ? this.catalogApi.getFilteredProducts(descriptor.query)
                : this.catalogApi.getProducts({
                    page: descriptor.query.page,
                    size: descriptor.query.size,
                    sortBy: descriptor.query.sortBy,
                    sortDir: descriptor.query.sortDir,
                  })
              : this.catalogApi.searchProducts(
                  descriptor.query.q,
                  descriptor.query.page,
                  descriptor.query.size,
                );

          return request$.pipe(
            map(
              (page): CatalogFetchOutcome => ({
                ok: true,
                descriptor,
                page,
              }),
            ),
            catchError((err: unknown) => {
              const message =
                err instanceof ApiError
                  ? err.message
                  : err instanceof Error
                    ? err.message
                    : 'Unable to load products right now.';
              return of<CatalogFetchOutcome>({
                ok: false,
                descriptor,
                message,
              });
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((outcome) => {
        if (this._activeSignature() !== outcome.descriptor.signature) {
          return;
        }
        if (outcome.ok) {
          this._items.set(outcome.page.content);
          this._page.set(outcome.page);
          this._errorMessage.set(null);
          this._status.set('loaded');
        } else {
          this._items.set([]);
          this._page.set(null);
          this._errorMessage.set(outcome.message);
          this._status.set('error');
        }
      });
  }

  loadCatalog(query: CatalogQuery, force = false): void {
    const signature = `catalog:${catalogQuerySignature(query)}`;
    if (!force && this._activeSignature() === signature && (this._status() === 'loaded' || this._status() === 'loading')) {
      return;
    }

    const descriptor: CatalogRequestDescriptor = {
      kind: 'catalog',
      query,
      signature,
    };
    this.dispatch(descriptor);
  }

  loadSearch(query: CatalogSearchQuery, force = false): void {
    if (!query.q.trim()) {
      this.resetIdle();
      return;
    }

    const signature = `search:${searchQuerySignature(query)}`;
    if (!force && this._activeSignature() === signature && (this._status() === 'loaded' || this._status() === 'loading')) {
      return;
    }

    const descriptor: CatalogRequestDescriptor = {
      kind: 'search',
      query,
      signature,
    };
    this.dispatch(descriptor);
  }

  retry(): void {
    if (!this.lastDescriptor) {
      return;
    }
    this.dispatch(this.lastDescriptor);
  }

  resetIdle(): void {
    this.lastDescriptor = null;
    this._activeSignature.set(null);
    this._items.set([]);
    this._page.set(null);
    this._errorMessage.set(null);
    this._status.set('idle');
  }

  private dispatch(descriptor: CatalogRequestDescriptor): void {
    this.lastDescriptor = descriptor;
    this._activeSignature.set(descriptor.signature);
    // Clear stale items and totals immediately so prior filter data never masquerades as the new query.
    this._items.set([]);
    this._page.set(null);
    this._errorMessage.set(null);
    this._status.set('loading');
    this.requests$.next(descriptor);
  }
}

