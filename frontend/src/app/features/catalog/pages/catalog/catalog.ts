import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  OnInit,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ProductGrid } from '../../../../shared/commerce/product-grid/product-grid';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { ActiveFilterChip, ActiveFilters } from '../../components/active-filters/active-filters';
import { CatalogFilterCriteria, CatalogFilters } from '../../components/catalog-filters/catalog-filters';
import { CatalogToolbar } from '../../components/catalog-toolbar/catalog-toolbar';
import { MobileFilterDrawer } from '../../components/mobile-filter-drawer/mobile-filter-drawer';
import {
  CatalogQuery,
  DEFAULT_CATALOG_PAGE_SIZE,
} from '../../data/catalog-query.model';
import {
  catalogQuerySignature,
  countActiveCatalogFilters,
  hasActiveCatalogFilters,
  parseCatalogQuery,
  serializeCatalogQuery,
} from '../../data/catalog-query.utils';
import { CatalogStore } from '../../data/catalog.store';
import { CategoryStore } from '../../data/category.store';

const INITIAL_QUERY: CatalogQuery = {
  categoryId: null,
  brand: null,
  minPrice: null,
  maxPrice: null,
  page: 0,
  size: DEFAULT_CATALOG_PAGE_SIZE,
  sortBy: 'createdAt',
  sortDir: 'desc',
};

@Component({
  selector: 'app-catalog-page',
  standalone: true,
  imports: [
    Breadcrumb,
    CatalogFilters,
    CatalogToolbar,
    ActiveFilters,
    ProductGrid,
    Pagination,
    MobileFilterDrawer,
  ],
  providers: [CatalogStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './catalog.html',
  styleUrl: './catalog.scss',
})
export class CatalogPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly categoryStore = inject(CategoryStore);
  protected readonly catalogStore = inject(CatalogStore);

  @ViewChild('catalogHeading') private catalogHeading?: ElementRef<HTMLHeadingElement>;

  protected readonly appliedQuery = signal<CatalogQuery>(INITIAL_QUERY);
  protected readonly mobileDrawerOpen = signal(false);

  private lastClampedSignature: string | null = null;

  protected readonly activeFilterCount = computed(() =>
    countActiveCatalogFilters(this.appliedQuery()),
  );

  protected readonly selectedCategory = computed(() => {
    const id = this.appliedQuery().categoryId;
    if (id === null) {
      return null;
    }
    return this.categoryStore.activeCategories().find((c) => c.id === id) ?? null;
  });

  protected readonly pageTitle = computed(() => {
    const cat = this.selectedCategory();
    if (cat) {
      return cat.name;
    }
    if (this.appliedQuery().categoryId !== null) {
      return 'Selected Department';
    }
    return 'All Products';
  });

  protected readonly pageSubtitle = computed(() => {
    const cat = this.selectedCategory();
    if (cat?.description) {
      return cat.description;
    }
    if (hasActiveCatalogFilters(this.appliedQuery())) {
      return 'Filtered catalog selection sorted and paginated across active items.';
    }
    return 'Explore all active departments with filtering, sorting, and category discovery.';
  });

  protected readonly breadcrumbs = computed<readonly BreadcrumbItem[]>(() => {
    const base: BreadcrumbItem[] = [
      { label: 'Home', route: '/' },
    ];
    const cat = this.selectedCategory();
    if (cat) {
      return [
        ...base,
        { label: 'Catalog', route: '/catalog' },
        { label: cat.name },
      ];
    }
    return [...base, { label: 'Catalog' }];
  });

  protected readonly emptyTitle = computed(() =>
    hasActiveCatalogFilters(this.appliedQuery())
      ? 'No matching products'
      : 'No active products available',
  );

  protected readonly emptyDescription = computed(() => {
    const cat = this.selectedCategory();
    if (cat && !hasActiveOtherFilters(this.appliedQuery())) {
      return `There are currently no active items listed in ${cat.name}.`;
    }
    if (hasActiveCatalogFilters(this.appliedQuery())) {
      return 'Try adjusting or clearing your active category, brand, or price filters.';
    }
    return 'Products will appear here once published to the catalog.';
  });

  protected readonly emptyActionLabel = computed(() =>
    hasActiveCatalogFilters(this.appliedQuery()) ? 'Clear all filters' : null,
  );

  constructor() {
    this.route.queryParams.pipe(takeUntilDestroyed()).subscribe((rawParams) => {
      const parsed = parseCatalogQuery(rawParams);
      if (parsed.needsNormalization) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: serializeCatalogQuery(parsed.query),
          replaceUrl: true,
        });
        return;
      }

      this.appliedQuery.set(parsed.query);
      this.catalogStore.loadCatalog(parsed.query);
    });

    effect(() => {
      const targetPage = this.catalogStore.outOfRangeTargetPage();
      if (targetPage === null) {
        return;
      }

      untracked(() => {
        const current = this.appliedQuery();
        const sig = catalogQuerySignature(current);
        if (this.lastClampedSignature === sig) {
          return;
        }
        this.lastClampedSignature = sig;
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: serializeCatalogQuery({ ...current, page: targetPage }),
          replaceUrl: true,
        });
      });
    });
  }

  ngOnInit(): void {
    this.categoryStore.loadCategories();
  }

  protected onFiltersApply(criteria: CatalogFilterCriteria): void {
    this.navigateWithQuery({
      ...this.appliedQuery(),
      categoryId: criteria.categoryId,
      brand: criteria.brand,
      minPrice: criteria.minPrice,
      maxPrice: criteria.maxPrice,
      page: 0,
    });
  }

  protected onRemoveChip(key: ActiveFilterChip['key']): void {
    const current = this.appliedQuery();
    const next: CatalogQuery = {
      ...current,
      categoryId: key === 'category' ? null : current.categoryId,
      brand: key === 'brand' ? null : current.brand,
      minPrice: key === 'minPrice' ? null : current.minPrice,
      maxPrice: key === 'maxPrice' ? null : current.maxPrice,
      page: 0,
    };
    this.navigateWithQuery(next);
  }

  protected clearAllFilters(): void {
    const current = this.appliedQuery();
    this.navigateWithQuery({
      ...current,
      categoryId: null,
      brand: null,
      minPrice: null,
      maxPrice: null,
      page: 0,
    });
  }

  protected onSortChange(sort: {
    readonly sortBy: CatalogQuery['sortBy'];
    readonly sortDir: CatalogQuery['sortDir'];
  }): void {
    this.navigateWithQuery({
      ...this.appliedQuery(),
      sortBy: sort.sortBy,
      sortDir: sort.sortDir,
      page: 0,
    });
  }

  protected onSizeChange(size: number): void {
    this.navigateWithQuery({
      ...this.appliedQuery(),
      size,
      page: 0,
    });
  }

  protected onPageChange(pageIndex: number): void {
    const current = this.appliedQuery();
    if (pageIndex === current.page) {
      return;
    }
    this.navigateWithQuery({
      ...current,
      page: Math.max(0, pageIndex),
    });

    const heading = this.catalogHeading?.nativeElement;
    if (heading && typeof heading.focus === 'function') {
      heading.focus({ preventScroll: false });
    }
  }

  private navigateWithQuery(next: CatalogQuery): void {
    this.lastClampedSignature = null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeCatalogQuery(next),
    });
  }
}

function hasActiveOtherFilters(q: CatalogQuery): boolean {
  return q.brand !== null || q.minPrice !== null || q.maxPrice !== null;
}

