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

  /** Curated Study shortlist favoring Books & Home & Kitchen catalog entries without duplicating Spotlight. */
  readonly studyProducts = computed<readonly ProductDto[]>(() => {
    const all = [...this._catalogItems(), ...this._topRated()];
    const seen = new Set<number>();
    const unique: ProductDto[] = [];
    for (const item of all) {
      if (seen.has(item.id)) {
        continue;
      }
      seen.add(item.id);
      unique.push(item);
    }

    const studyMatches = unique.filter((p) => {
      const cat = p.categoryName?.trim().toLowerCase() ?? '';
      return cat === 'books' || cat === 'home & kitchen';
    });
    return (studyMatches.length > 0 ? studyMatches : unique).slice(0, 3);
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
