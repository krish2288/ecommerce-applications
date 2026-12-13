import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ProductGrid } from '../../../../shared/commerce/product-grid/product-grid';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import {
  CATALOG_PAGE_SIZE_OPTIONS,
  CatalogSearchQuery,
  DEFAULT_CATALOG_PAGE_SIZE,
} from '../../data/catalog-query.model';
import {
  parseSearchQuery,
  searchQuerySignature,
  serializeSearchQuery,
} from '../../data/catalog-query.utils';
import { CatalogStore } from '../../data/catalog.store';

const INITIAL_SEARCH: CatalogSearchQuery = {
  q: '',
  page: 0,
  size: DEFAULT_CATALOG_PAGE_SIZE,
};

@Component({
  selector: 'app-search-page',
  standalone: true,
  imports: [
    RouterLink,
    Breadcrumb,
    Button,
    Icon,
    EmptyState,
    ProductGrid,
    Pagination,
    Select,
  ],
  providers: [CatalogStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './search.html',
  styleUrl: './search.scss',
})
export class SearchPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly catalogStore = inject(CatalogStore);

  @ViewChild('searchHeading') private searchHeading?: ElementRef<HTMLHeadingElement>;

  protected readonly appliedSearch = signal<CatalogSearchQuery>(INITIAL_SEARCH);
  protected readonly draftKeyword = signal('');
  private lastClampedSignature: string | null = null;

  protected readonly breadcrumbs: readonly BreadcrumbItem[] = [
    { label: 'Home', route: '/' },
    { label: 'Catalog', route: '/catalog' },
    { label: 'Search' },
  ];

  protected readonly pageSizeOptions: readonly SelectOption<number>[] =
    CATALOG_PAGE_SIZE_OPTIONS.map((size) => ({
      value: size,
      label: `${size} per page`,
    }));

  protected readonly summaryText = computed(() => {
    const q = this.appliedSearch().q;
    if (!q) {
      return 'Enter a keyword to search active products by name, description, or brand.';
    }
    if (this.catalogStore.status() === 'loading') {
      return 'Searching catalog...';
    }
    if (this.catalogStore.status() !== 'loaded') {
      return null;
    }
    const total = this.catalogStore.totalElements();
    if (total === 0) {
      return `0 matches found for “${q}”`;
    }
    const start = this.appliedSearch().page * this.appliedSearch().size + 1;
    const end = Math.min(total, start + this.appliedSearch().size - 1);
    return `Showing ${start}–${end} of ${total} ${total === 1 ? 'result' : 'results'}`;
  });

  constructor() {
    this.route.queryParams.pipe(takeUntilDestroyed()).subscribe((rawParams) => {
      const parsed = parseSearchQuery(rawParams);
      if (parsed.needsNormalization) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: serializeSearchQuery(parsed.query),
          replaceUrl: true,
        });
        return;
      }

      this.appliedSearch.set(parsed.query);
      this.draftKeyword.set(parsed.query.q);
      this.catalogStore.loadSearch(parsed.query);
    });

    effect(() => {
      const targetPage = this.catalogStore.outOfRangeTargetPage();
      if (targetPage === null) {
        return;
      }

      untracked(() => {
        const current = this.appliedSearch();
        const sig = searchQuerySignature(current);
        if (this.lastClampedSignature === sig) {
          return;
        }
        this.lastClampedSignature = sig;
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: serializeSearchQuery({ ...current, page: targetPage }),
          replaceUrl: true,
        });
      });
    });
  }

  protected onKeywordInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.draftKeyword.set(target?.value ?? '');
  }

  protected onSearchSubmit(event: Event): void {
    event.preventDefault();
    const trimmed = this.draftKeyword().trim();
    this.lastClampedSignature = null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeSearchQuery({
        q: trimmed,
        page: 0,
        size: this.appliedSearch().size,
      }),
    });
  }

  protected clearSearch(): void {
    this.draftKeyword.set('');
    this.lastClampedSignature = null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {},
    });
  }

  protected onSizeChange(value: number | string | null): void {
    const size = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(size) || size <= 0) {
      return;
    }
    this.lastClampedSignature = null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeSearchQuery({
        q: this.appliedSearch().q,
        page: 0,
        size,
      }),
    });
  }

  protected onPageChange(pageIndex: number): void {
    const current = this.appliedSearch();
    if (pageIndex === current.page) {
      return;
    }
    this.lastClampedSignature = null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeSearchQuery({
        ...current,
        page: Math.max(0, pageIndex),
      }),
    });

    const heading = this.searchHeading?.nativeElement;
    if (heading && typeof heading.focus === 'function') {
      heading.focus({ preventScroll: false });
    }
  }

  protected browseCatalog(): void {
    void this.router.navigate(['/catalog']);
  }
}

