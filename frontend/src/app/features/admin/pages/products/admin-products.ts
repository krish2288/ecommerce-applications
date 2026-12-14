import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import {
  CATALOG_SORT_OPTIONS,
  CatalogSortField,
  SortDirection,
} from '../../../catalog/data/catalog-query.model';
import { CreateProductRequest, UpdateProductRequest } from '../../../catalog/data/catalog-api.service';
import { ProductDto } from '../../../catalog/data/product.model';
import { AdminProductFormDrawer } from '../../components/admin-product-form-drawer/admin-product-form-drawer';
import { AdminProductTable } from '../../components/admin-product-table/admin-product-table';
import {
  ADMIN_PRODUCT_PAGE_SIZE_OPTIONS,
  AdminProductQuery,
} from '../../data/admin-product.model';
import { AdminProductStore } from '../../data/admin-product.store';
import {
  createDefaultAdminProductQuery,
  hasActiveAdminProductFilters,
  parseAdminProductQueryParams,
  parseStrictProductPrice,
  serializeAdminProductQueryParams,
} from '../../data/admin-product.utils';

@Component({
  selector: 'app-admin-products-page',
  standalone: true,
  imports: [
    DatePipe,
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    Pagination,
    Select,
    Skeleton,
    AdminProductTable,
    AdminProductFormDrawer,
  ],
  providers: [AdminProductStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-products.html',
  styleUrl: './admin-products.scss',
})
export class AdminProductsPage {
  protected readonly store = inject(AdminProductStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly draftKeyword = signal('');
  protected readonly draftCategoryId = signal<string>('');
  protected readonly draftBrand = signal('');
  protected readonly draftMinPrice = signal('');
  protected readonly draftMaxPrice = signal('');
  protected readonly draftSortKey = signal('createdAt:desc');
  protected readonly filterValidationError = signal<string | null>(null);

  protected readonly categoryOptions = computed<readonly SelectOption<string>[]>(() => [
    { label: 'All active categories', value: '' },
    ...this.store.categories().map((cat) => ({ label: cat.name, value: String(cat.id) })),
  ]);

  protected readonly sortOptions: readonly SelectOption<string>[] = CATALOG_SORT_OPTIONS.map(
    (opt) => ({ label: opt.label, value: opt.key }),
  );

  protected readonly pageSizeOptions: readonly SelectOption<number>[] =
    ADMIN_PRODUCT_PAGE_SIZE_OPTIONS.map((sz) => ({ label: `${sz} per page`, value: sz }));

  protected readonly hasActiveFilters = computed(() =>
    hasActiveAdminProductFilters(this.store.query()),
  );

  protected readonly isEmptyResults = computed(
    () =>
      this.store.listStatus() === 'loaded' &&
      this.store.items().length === 0 &&
      this.store.outOfRangePage() === null,
  );

  protected readonly pageAmbiguousOutcome = computed(() => {
    const out = this.store.ambiguousOutcome();
    return out && this.store.drawerMode() === 'closed' ? out : null;
  });

  constructor() {
    this.store.loadCategories();

    effect(() => {
      const recoveredPage = this.store.outOfRangePage();
      if (recoveredPage === null) {
        return;
      }
      untracked(() => {
        const nextQuery: AdminProductQuery = { ...this.store.query(), page: recoveredPage };
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: serializeAdminProductQueryParams(nextQuery),
          replaceUrl: true,
        });
      });
    });

    this.route.queryParams.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const parsed = parseAdminProductQueryParams(params);
      if (parsed.needsNormalization) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: serializeAdminProductQueryParams(parsed.query),
          replaceUrl: true,
        });
        return;
      }
      this.syncDraftControlsFromQuery(parsed.query);
      this.store.loadProducts(parsed.query);
    });
  }

  protected onSearchSubmit(event: Event): void {
    event.preventDefault();
    this.filterValidationError.set(null);
    const keyword = this.draftKeyword().trim();
    const current = this.store.query();

    if (!keyword) {
      this.navigateWithQuery({ ...createDefaultAdminProductQuery(), size: current.size });
      return;
    }

    // Backend /api/products/search cannot be combined with filter or sort parameters.
    this.navigateWithQuery({
      ...createDefaultAdminProductQuery(),
      q: keyword,
      page: 0,
      size: current.size,
    });
  }

  protected onClearSearch(): void {
    this.draftKeyword.set('');
    this.filterValidationError.set(null);
    this.navigateWithQuery({
      ...createDefaultAdminProductQuery(),
      size: this.store.query().size,
    });
  }

  protected onApplyFilters(event: Event): void {
    event.preventDefault();
    if (this.store.isSearchActive()) {
      return;
    }

    const minRaw = this.draftMinPrice().trim();
    const maxRaw = this.draftMaxPrice().trim();
    const minPrice = minRaw === '' ? null : parseStrictProductPriceOrZero(minRaw);
    const maxPrice = maxRaw === '' ? null : parseStrictProductPriceOrZero(maxRaw);

    if (minRaw !== '' && minPrice === null) {
      this.filterValidationError.set('Minimum price must be 0 or greater (max 2 decimals).');
      return;
    }
    if (maxRaw !== '' && maxPrice === null) {
      this.filterValidationError.set('Maximum price must be 0 or greater (max 2 decimals).');
      return;
    }
    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
      this.filterValidationError.set('Minimum price cannot exceed maximum price.');
      return;
    }

    this.filterValidationError.set(null);
    const categoryId = Number(this.draftCategoryId()) || null;
    const brand = this.draftBrand().trim() || null;
    const [rawField, rawDir] = this.draftSortKey().split(':');
    const sortBy = (rawField as CatalogSortField) || 'createdAt';
    const sortDir: SortDirection = rawDir === 'asc' ? 'asc' : 'desc';

    this.navigateWithQuery({
      q: '',
      categoryId,
      brand,
      minPrice,
      maxPrice,
      page: 0,
      size: this.store.query().size,
      sortBy,
      sortDir,
    });
  }

  protected onSortChange(nextKey: string | null): void {
    if (!nextKey || this.store.isSearchActive()) {
      return;
    }
    this.draftSortKey.set(nextKey);
    const [rawField, rawDir] = nextKey.split(':');
    const current = this.store.query();
    this.navigateWithQuery({
      ...current,
      page: 0,
      sortBy: (rawField as CatalogSortField) || 'createdAt',
      sortDir: rawDir === 'asc' ? 'asc' : 'desc',
    });
  }

  protected onPageSizeChange(nextSize: number | null): void {
    if (!nextSize) {
      return;
    }
    const current = this.store.query();
    this.navigateWithQuery({ ...current, page: 0, size: nextSize });
  }

  protected onPageChange(nextPage: number): void {
    const current = this.store.query();
    this.navigateWithQuery({ ...current, page: Math.max(0, nextPage) });
  }

  protected onResetAllFilters(): void {
    this.filterValidationError.set(null);
    this.navigateWithQuery({
      ...createDefaultAdminProductQuery(),
      size: this.store.query().size,
    });
  }

  protected onOpenCreate(): void {
    this.store.openCreateDrawer();
  }

  protected onEditRequested(product: ProductDto): void {
    this.store.openEditDrawer(product.id);
  }

  protected onCreateSubmitted(payload: CreateProductRequest): void {
    this.store.createProduct(payload, (created) => {
      this.toast.success('Product created', `${created.name} (${created.sku}) is now ACTIVE.`);
    });
  }

  protected onUpdateSubmitted(event: {
    readonly id: number;
    readonly payload: UpdateProductRequest;
    readonly baseline: ProductDto;
  }): void {
    this.store.updateProduct(event.id, event.payload, event.baseline, (updated) => {
      this.toast.success('Product updated', `Saved changes for ${updated.name} (${updated.sku}).`);
    });
  }

  protected onDeactivateRequested(product: ProductDto): void {
    if (this.store.isMutating()) {
      return;
    }

    this.store.fetchAuthoritativeTarget(product.id).subscribe((fresh) => {
      if (!fresh) {
        this.store.refreshCurrentList();
        return;
      }
      if (String(fresh.status).toUpperCase() !== 'ACTIVE') {
        this.toast.info(
          'Already inactive',
          `${fresh.name} (${fresh.sku}) is currently ${fresh.status}.`,
        );
        this.store.refreshCurrentList();
        return;
      }

      this.confirmDialog
        .confirm({
          title: 'Deactivate Product',
          message:
            `Deactivate "${fresh.name}" (SKU: ${fresh.sku})? This performs a soft deletion (status changes to INACTIVE), removes the product from active storefront and search listings, and preserves historical order/payment snapshots. Inventory rows remain untouched in Inventory Service (Phase 9.13), and product reactivation is unsupported here.`,
          confirmLabel: 'Deactivate Product',
          cancelLabel: 'Keep Product',
          variant: 'destructive',
        })
        .subscribe((confirmed) => {
          if (!confirmed) {
            return;
          }
          this.store.deactivateProduct(fresh, () => {
            this.toast.success(
              'Product deactivated',
              `${fresh.name} (${fresh.sku}) moved to INACTIVE status.`,
            );
          });
        });
    });
  }

  private syncDraftControlsFromQuery(query: AdminProductQuery): void {
    this.draftKeyword.set(query.q);
    this.draftCategoryId.set(query.categoryId ? String(query.categoryId) : '');
    this.draftBrand.set(query.brand ?? '');
    this.draftMinPrice.set(query.minPrice !== null ? String(query.minPrice) : '');
    this.draftMaxPrice.set(query.maxPrice !== null ? String(query.maxPrice) : '');
    this.draftSortKey.set(`${query.sortBy}:${query.sortDir}`);
  }

  private navigateWithQuery(query: AdminProductQuery): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeAdminProductQueryParams(query),
    });
  }
}

function parseStrictProductPriceOrZero(raw: string): number | null {
  if (raw === '0' || raw === '0.0' || raw === '0.00') {
    return 0;
  }
  return parseStrictProductPrice(raw);
}
