import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Checkbox } from '../../../../shared/ui/checkbox/checkbox';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import {
  CreateInventoryRequest,
  InventoryDto,
  UpdateInventoryThresholdRequest,
} from '../../../inventory/data/inventory.model';
import { AdminInventoryAdjustDrawer } from '../../components/admin-inventory-adjust-drawer/admin-inventory-adjust-drawer';
import { AdminInventoryProvisionDrawer } from '../../components/admin-inventory-provision-drawer/admin-inventory-provision-drawer';
import { AdminInventoryTable } from '../../components/admin-inventory-table/admin-inventory-table';
import {
  ADMIN_INVENTORY_PAGE_SIZE_OPTIONS,
  AdminInventoryQuery,
  AdminInventoryRow,
  AdminInventorySortDir,
  AdminInventorySortField,
  AdminInventoryStatusFilter,
} from '../../data/admin-inventory.model';
import { AdminInventoryMutationRegistry } from '../../data/admin-inventory-mutation-registry.service';
import { AdminInventoryStore } from '../../data/admin-inventory.store';
import {
  createDefaultAdminInventoryQuery,
  filterSortAndPaginateInventory,
  hasActiveAdminInventoryFilters,
  parseAdminInventoryQueryParams,
  serializeAdminInventoryQueryParams,
} from '../../data/admin-inventory.utils';

@Component({
  selector: 'app-admin-inventory-page',
  standalone: true,
  imports: [
    DatePipe,
    RouterLink,
    Badge,
    Button,
    Checkbox,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    Pagination,
    Select,
    Skeleton,
    AdminInventoryTable,
    AdminInventoryProvisionDrawer,
    AdminInventoryAdjustDrawer,
  ],
  providers: [AdminInventoryStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-inventory.html',
  styleUrl: './admin-inventory.scss',
})
export class AdminInventoryPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly registry = inject(AdminInventoryMutationRegistry);
  protected readonly store = inject(AdminInventoryStore);

  private readonly routeQueryParams = toSignal(this.route.queryParams, {
    initialValue: this.route.snapshot.queryParams,
  });

  private readonly parsedQuery = computed(() =>
    parseAdminInventoryQueryParams(this.routeQueryParams()),
  );
  protected readonly query = computed(() => this.parsedQuery().query);

  protected readonly draftKeyword = signal('');
  protected readonly draftWarehouse = signal('');
  protected readonly draftSort = signal('productId:asc');

  protected readonly hasActiveFilters = computed(() =>
    hasActiveAdminInventoryFilters(this.query()),
  );

  protected readonly viewResult = computed(() =>
    filterSortAndPaginateInventory(this.store.rows(), this.query()),
  );

  protected readonly warehouseOptions = computed<readonly SelectOption<string>[]>(() => [
    { value: '', label: 'All Warehouses' },
    ...this.store.distinctWarehouses().map((wh) => ({
      value: wh,
      label: wh,
    })),
  ]);

  protected readonly sortOptions: readonly SelectOption<string>[] = [
    { value: 'productId:asc', label: 'Product ID (Low to High)' },
    { value: 'availableQuantity:asc', label: 'Available Stock (Lowest First)' },
    { value: 'availableQuantity:desc', label: 'Available Stock (Highest First)' },
    { value: 'reservedQuantity:desc', label: 'Reserved Stock (Highest First)' },
    { value: 'reorderLevel:asc', label: 'Reorder Level (Lowest First)' },
    { value: 'sku:asc', label: 'SKU (A–Z)' },
    { value: 'updatedAt:desc', label: 'Last Updated (Newest First)' },
  ];

  protected readonly pageSizeOptions: readonly SelectOption<string>[] =
    ADMIN_INVENTORY_PAGE_SIZE_OPTIONS.map((size) => ({
      value: String(size),
      label: `${size} per page`,
    }));

  protected readonly isGlobalEmpty = computed(
    () =>
      this.store.listStatus() === 'loaded' &&
      this.store.inventoryRecords().length === 0,
  );

  protected readonly isFilteredEmpty = computed(
    () =>
      this.store.listStatus() === 'loaded' &&
      this.store.inventoryRecords().length > 0 &&
      this.viewResult().totalFiltered === 0,
  );

  protected readonly pageAmbiguousOutcome = computed(() => {
    const out = this.store.ambiguousOutcome();
    return out && this.store.drawerMode() === 'closed' ? out : null;
  });

  protected readonly adjustTargetHasUnresolved = computed(() => {
    const target = this.store.adjustTargetInventory();
    return target
      ? this.store.storageCorrupted() || this.registry.unresolvedAddStockMap().has(target.productId)
      : false;
  });

  protected readonly adjustTargetUnresolvedRecord = computed(() => {
    const target = this.store.adjustTargetInventory();
    return target ? this.registry.getUnresolvedAddStock(target.productId) : null;
  });

  protected readonly unresolvedMap = this.registry.unresolvedAddStockMap;

  protected readonly acknowledgedPageWarningIds = signal<ReadonlySet<number>>(new Set());
  protected readonly acknowledgedCorruptedStorage = signal(false);

  constructor() {
    this.store.loadInventoryAndCatalog();

    effect(() => {
      const parsed = this.parsedQuery();
      untracked(() => {
        if (parsed.needsNormalization) {
          this.navigateWithQuery(parsed.query, true);
          return;
        }
        this.draftKeyword.set(parsed.query.q);
        this.draftWarehouse.set(parsed.query.warehouse);
        this.draftSort.set(`${parsed.query.sortBy}:${parsed.query.sortDir}`);
      });
    });

    effect(() => {
      if (this.store.listStatus() !== 'loaded') {
        return;
      }
      const targetPage = this.viewResult().outOfRangeTargetPage;
      const currentPage = this.query().page;
      if (targetPage !== null && targetPage !== currentPage) {
        untracked(() => {
          this.navigateWithQuery({ ...this.query(), page: targetPage }, true);
        });
      }
    });
  }

  protected onStatusFilter(status: AdminInventoryStatusFilter): void {
    if (this.query().status === status) {
      return;
    }
    this.navigateWithQuery({
      ...this.query(),
      status,
      page: 0,
    });
  }

  protected onApplyFilters(event: Event): void {
    event.preventDefault();
    const [rawField, rawDir] = this.draftSort().split(':');
    const sortBy = (rawField || 'productId') as AdminInventorySortField;
    const sortDir = (rawDir === 'desc' ? 'desc' : 'asc') as AdminInventorySortDir;

    this.navigateWithQuery({
      ...this.query(),
      q: this.draftKeyword().trim(),
      warehouse: this.draftWarehouse().trim(),
      sortBy,
      sortDir,
      page: 0,
    });
  }

  protected onClearFilters(): void {
    const defaults = createDefaultAdminInventoryQuery();
    this.draftKeyword.set('');
    this.draftWarehouse.set('');
    this.draftSort.set(`${defaults.sortBy}:${defaults.sortDir}`);
    this.navigateWithQuery(defaults);
  }

  protected onPageSizeChanged(rawSize: string | null): void {
    const parsed = Number(rawSize);
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed === this.query().size) {
      return;
    }
    this.navigateWithQuery({
      ...this.query(),
      size: parsed,
      page: 0,
    });
  }

  protected onPageChanged(page: number): void {
    if (!Number.isSafeInteger(page) || page < 0 || page === this.query().page) {
      return;
    }
    this.navigateWithQuery({
      ...this.query(),
      page,
    });
  }

  protected onOpenProvision(): void {
    this.store.openProvisionDrawer();
  }

  protected onAdjustRequested(row: AdminInventoryRow): void {
    this.store.openAdjustDrawer(row);
  }

  protected onInspectUnresolvedRow(productId: number): void {
    const row = this.store.rows().find((item) => item.inventory.productId === productId);
    if (row) {
      this.store.openAdjustDrawer(row);
    }
  }

  protected isPageWarningAcknowledged(productId: number): boolean {
    return this.acknowledgedPageWarningIds().has(productId);
  }

  protected onTogglePageWarningAcknowledge(productId: number, checked: boolean): void {
    const next = new Set(this.acknowledgedPageWarningIds());
    if (checked) {
      next.add(productId);
    } else {
      next.delete(productId);
    }
    this.acknowledgedPageWarningIds.set(next);
  }

  protected onAcknowledgeUnresolvedOnPage(productId: number): void {
    if (!this.isPageWarningAcknowledged(productId)) {
      return;
    }
    if (this.store.acknowledgeUnresolvedAddStock(productId, true)) {
      const next = new Set(this.acknowledgedPageWarningIds());
      next.delete(productId);
      this.acknowledgedPageWarningIds.set(next);
    }
  }

  protected onAcknowledgeFromDrawer(event: {
    readonly productId: number;
    readonly confirmed: boolean;
  }): void {
    if (this.store.acknowledgeUnresolvedAddStock(event.productId, event.confirmed)) {
      const next = new Set(this.acknowledgedPageWarningIds());
      next.delete(event.productId);
      this.acknowledgedPageWarningIds.set(next);
    }
  }

  protected onAcknowledgeCorruptedStorage(): void {
    if (!this.acknowledgedCorruptedStorage()) {
      return;
    }
    if (this.store.acknowledgeCorruptedRecovery(true)) {
      this.acknowledgedCorruptedStorage.set(false);
    }
  }

  protected onProvisionSubmitted(payload: CreateInventoryRequest): void {
    this.store.provisionInventory(payload, (created) => {
      this.toast.success(
        'Inventory initialized',
        `${created.sku} initialized with ${created.availableQuantity} available units (reorder level ${created.reorderLevel}).`,
      );
    });
  }

  protected onAddStockSubmitted(event: {
    readonly productId: number;
    readonly quantity: number;
    readonly baseline: InventoryDto;
    readonly acknowledgedUnresolved: boolean;
  }): void {
    this.store.addStock(
      event.productId,
      event.quantity,
      event.baseline,
      event.acknowledgedUnresolved,
      (updated) => {
        this.toast.success(
          'Stock replenished',
          `Added +${event.quantity} units to ${updated.sku}. Available balance: ${updated.availableQuantity} (${updated.stockStatus}).`,
        );
      },
    );
  }

  protected onThresholdSubmitted(event: {
    readonly productId: number;
    readonly payload: UpdateInventoryThresholdRequest;
    readonly baseline: InventoryDto;
  }): void {
    this.store.updateThresholdAndLocation(
      event.productId,
      event.payload,
      event.baseline,
      false,
      (updated) => {
        this.toast.success(
          'Threshold settings saved',
          `Updated ${updated.sku}: reorder level ${updated.reorderLevel}, warehouse ${updated.warehouseLocation || 'Unassigned'}.`,
        );
      },
    );
  }

  protected onConflictReload(latest: InventoryDto): void {
    this.store.adoptThresholdConflictLatest(latest);
  }

  private navigateWithQuery(next: AdminInventoryQuery, replaceUrl = false): void {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeAdminInventoryQueryParams(next),
      replaceUrl,
    });
  }
}
