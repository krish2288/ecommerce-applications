import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { ApiError } from '../../../core/errors/api-error.model';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';

export type CatalogLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * Shared homepage catalog store deduplicating `GET /api/products/top-rated` and
 * `GET /api/products` across Featured, Spotlight, Quiet Study, and Product Collection sections.
 */
@Injectable({ providedIn: 'root' })
export class HomeCatalogStore {
  private readonly catalogApi = inject(CatalogApiService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _topRated = signal<readonly ProductDto[]>([]);
  private readonly _topRatedStatus = signal<CatalogLoadStatus>('idle');
  private readonly _topRatedError = signal<string | null>(null);

  private readonly _catalogItems = signal<readonly ProductDto[]>([]);
  private readonly _catalogStatus = signal<CatalogLoadStatus>('idle');
  private readonly _catalogError = signal<string | null>(null);

  private topRatedSub: Subscription | null = null;
  private catalogSub: Subscription | null = null;

  readonly topRated = this._topRated.asReadonly();
  readonly topRatedStatus = this._topRatedStatus.asReadonly();
  readonly topRatedError = this._topRatedError.asReadonly();

  readonly catalogItems = this._catalogItems.asReadonly();
  readonly catalogStatus = this._catalogStatus.asReadonly();
  readonly catalogError = this._catalogError.asReadonly();

  /** Featured grid: active top-rated items (capped cleanly to 4 for desktop symmetry). */
  readonly featuredProducts = computed(() =>
    this._topRated()
      .filter((p) => !p.status || p.status.toUpperCase() === 'ACTIVE')
      .slice(0, 4),
  );

  /** Secondary catalog collection avoiding immediate repetition with the top 4 featured cards. */
  readonly collectionProducts = computed(() => {
    const featuredIds = new Set(this.featuredProducts().map((p) => p.id));
    const active = this._catalogItems().filter(
      (p) => !p.status || p.status.toUpperCase() === 'ACTIVE',
    );
    const nonDuplicate = active.filter((p) => !featuredIds.has(p.id));
    return (nonDuplicate.length >= 4 ? nonDuplicate : active).slice(0, 4);
  });

  /** Resolves verified spotlight product `ELEC-005` (`Mechanical Gaming Keyboard`) if returned by backend. */
  readonly spotlightProduct = computed<ProductDto | null>(() => {
    const all = [...this._topRated(), ...this._catalogItems()];
    return all.find((p) => p.sku?.trim().toUpperCase() === 'ELEC-005') ?? null;
  });

  /**
   * Curated Quiet Study shortlist strictly preferring technical books, quiet room air,
   * and workspace focus accessories — excluding Spotlight (`ELEC-005`) and kitchen cookware/appliances.
   */
  readonly studyProducts = computed<readonly ProductDto[]>(() => {
    const studySkuPriority = [
      'BK-004',
      'BK-003',
      'HK-003',
      'BK-005',
      'ELEC-003',
      'ELEC-001',
      'BK-001',
      'BK-002',
    ] as const;

    const bySku = new Map<string, ProductDto>();
    for (const item of [...this._catalogItems(), ...this._topRated()]) {
      if (item.status && item.status.toUpperCase() !== 'ACTIVE') {
        continue;
      }
      const sku = item.sku?.trim().toUpperCase();
      if (sku && !bySku.has(sku)) {
        bySku.set(sku, item);
      }
    }

    const curated: ProductDto[] = [];
    for (const sku of studySkuPriority) {
      const match = bySku.get(sku);
      if (match) {
        curated.push(match);
      }
      if (curated.length === 3) {
        break;
      }
    }
    return curated;
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.topRatedSub?.unsubscribe();
      this.catalogSub?.unsubscribe();
      this.topRatedSub = null;
      this.catalogSub = null;
    });
  }

  loadHomeCatalog(force = false): void {
    this.loadTopRated(force);
    this.loadCatalogPage(force);
  }

  loadTopRated(force = false): void {
    if (this._topRatedStatus() === 'loading') {
      return;
    }
    if (!force && this._topRatedStatus() === 'loaded') {
      return;
    }

    this.topRatedSub?.unsubscribe();
    this._topRatedStatus.set('loading');
    this._topRatedError.set(null);

    this.topRatedSub = this.catalogApi.getTopRatedProducts(8).subscribe({
      next: (products) => {
        this._topRated.set(products);
        this._topRatedStatus.set('loaded');
      },
      error: (err: unknown) => {
        this._topRatedError.set(
          err instanceof ApiError
            ? err.message
            : 'Unable to load top-rated catalog items right now.',
        );
        this._topRatedStatus.set('error');
      },
    });
  }

  loadCatalogPage(force = false): void {
    if (this._catalogStatus() === 'loading') {
      return;
    }
    if (!force && this._catalogStatus() === 'loaded') {
      return;
    }

    this.catalogSub?.unsubscribe();
    this._catalogStatus.set('loading');
    this._catalogError.set(null);

    this.catalogSub = this.catalogApi
      .getProducts({ page: 0, size: 32, sortBy: 'createdAt', sortDir: 'desc' })
      .subscribe({
        next: (page) => {
          this._catalogItems.set(page.content);
          this._catalogStatus.set('loaded');
        },
        error: (err: unknown) => {
          this._catalogError.set(
            err instanceof ApiError
              ? err.message
              : 'Unable to load catalog items right now.',
          );
          this._catalogStatus.set('error');
        },
      });
  }
}
