import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { CategoryDto } from '../../data/category.model';
import { CatalogQuery } from '../../data/catalog-query.model';

export interface ActiveFilterChip {
  readonly key: 'category' | 'brand' | 'minPrice' | 'maxPrice';
  readonly label: string;
  readonly ariaLabel: string;
}

@Component({
  selector: 'app-active-filters',
  standalone: true,
  imports: [Icon, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './active-filters.html',
  styleUrl: './active-filters.scss',
})
export class ActiveFilters {
  readonly query = input.required<CatalogQuery>();
  readonly categories = input<readonly CategoryDto[]>([]);

  readonly removeFilter = output<ActiveFilterChip['key']>();
  readonly clearAll = output<void>();

  protected readonly chips = computed<readonly ActiveFilterChip[]>(() => {
    const q = this.query();
    const list: ActiveFilterChip[] = [];

    if (q.categoryId !== null) {
      const cat = this.categories().find((c) => c.id === q.categoryId);
      const catName = cat ? cat.name : `Department #${q.categoryId}`;
      list.push({
        key: 'category',
        label: `Category: ${catName}`,
        ariaLabel: `Remove Category filter: ${catName}`,
      });
    }

    if (q.brand !== null) {
      list.push({
        key: 'brand',
        label: `Brand: ${q.brand}`,
        ariaLabel: `Remove Brand filter: ${q.brand}`,
      });
    }

    if (q.minPrice !== null) {
      const formatted = formatPriceChip(q.minPrice);
      list.push({
        key: 'minPrice',
        label: `Min: ₹${formatted}`,
        ariaLabel: `Remove minimum price filter ₹${formatted}`,
      });
    }

    if (q.maxPrice !== null) {
      const formatted = formatPriceChip(q.maxPrice);
      list.push({
        key: 'maxPrice',
        label: `Max: ₹${formatted}`,
        ariaLabel: `Remove maximum price filter ₹${formatted}`,
      });
    }

    return list;
  });
}

function formatPriceChip(value: number): string {
  return Number.isInteger(value)
    ? value.toLocaleString('en-IN')
    : value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

