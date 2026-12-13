import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { CatalogLoadStatus } from '../../../home/data/home-catalog.store';
import {
  CATALOG_PAGE_SIZE_OPTIONS,
  CATALOG_SORT_OPTIONS,
  CatalogQuery,
} from '../../data/catalog-query.model';

@Component({
  selector: 'app-catalog-toolbar',
  standalone: true,
  imports: [Button, Icon, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './catalog-toolbar.html',
  styleUrl: './catalog-toolbar.scss',
})
export class CatalogToolbar {
  readonly query = input.required<CatalogQuery>();
  readonly activeFilterCount = input<number>(0);
  readonly totalElements = input<number>(0);
  readonly status = input<CatalogLoadStatus>('idle');
  readonly filterDrawerOpen = input<boolean>(false);

  readonly openMobileFilters = output<void>();
  readonly sortChange = output<{
    readonly sortBy: CatalogQuery['sortBy'];
    readonly sortDir: CatalogQuery['sortDir'];
  }>();
  readonly sizeChange = output<number>();

  protected readonly sortKey = computed(() => `${this.query().sortBy}:${this.query().sortDir}`);

  protected readonly sortOptions = computed<readonly SelectOption<string>[]>(() => {
    const base: SelectOption<string>[] = CATALOG_SORT_OPTIONS.map((opt) => ({
      value: opt.key,
      label: opt.label,
    }));
    const current = this.sortKey();
    if (!base.some((opt) => opt.value === current)) {
      base.push({
        value: current,
        label: `Sorted: ${this.query().sortBy} (${this.query().sortDir.toUpperCase()})`,
      });
    }
    return base;
  });

  protected readonly pageSizeOptions: readonly SelectOption<number>[] =
    CATALOG_PAGE_SIZE_OPTIONS.map((size) => ({
      value: size,
      label: `${size} per page`,
    }));

  protected readonly summaryText = computed(() => {
    const currentStatus = this.status();
    if (currentStatus === 'loading' || currentStatus === 'idle') {
      return 'Loading catalog...';
    }
    if (currentStatus === 'error') {
      return 'Results unavailable';
    }
    const total = this.totalElements();
    if (total === 0) {
      return '0 products';
    }
    const start = this.query().page * this.query().size + 1;
    const end = Math.min(total, start + this.query().size - 1);
    return `Showing ${start}–${end} of ${total} ${total === 1 ? 'product' : 'products'}`;
  });

  protected onSortSelect(value: string | null): void {
    if (!value) {
      return;
    }
    const preset = CATALOG_SORT_OPTIONS.find((opt) => opt.key === value);
    if (preset) {
      this.sortChange.emit({ sortBy: preset.sortBy, sortDir: preset.sortDir });
      return;
    }
    const [sortBy, sortDir] = value.split(':') as [CatalogQuery['sortBy'], CatalogQuery['sortDir']];
    if (sortBy && (sortDir === 'asc' || sortDir === 'desc')) {
      this.sortChange.emit({ sortBy, sortDir });
    }
  }

  protected onSizeSelect(value: number | string | null): void {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      this.sizeChange.emit(numeric);
    }
  }
}

