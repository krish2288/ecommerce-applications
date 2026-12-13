import {
  ChangeDetectionStrategy,
  Component,
  effect,
  input,
  output,
  signal,
  ViewChild,
} from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { CategoryDto } from '../../data/category.model';
import { CatalogFilterCriteria, CatalogFilters } from '../catalog-filters/catalog-filters';

@Component({
  selector: 'app-mobile-filter-drawer',
  standalone: true,
  imports: [Drawer, CatalogFilters, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './mobile-filter-drawer.html',
  styleUrl: './mobile-filter-drawer.scss',
})
export class MobileFilterDrawer {
  @ViewChild(CatalogFilters) private filtersPanel?: CatalogFilters;

  readonly open = input<boolean>(false);
  readonly categories = input<readonly CategoryDto[]>([]);
  readonly categoriesLoading = input<boolean>(false);
  readonly categoriesError = input<string | null>(null);
  readonly categoryId = input<number | null>(null);
  readonly brand = input<string | null>(null);
  readonly minPrice = input<number | null>(null);
  readonly maxPrice = input<number | null>(null);

  readonly openChange = output<boolean>();
  readonly applyFilters = output<CatalogFilterCriteria>();
  readonly clearFilters = output<void>();
  readonly retryCategories = output<void>();

  protected readonly resetNonce = signal(0);

  constructor() {
    let wasOpen = false;
    effect(() => {
      const isOpen = this.open();
      if (isOpen && !wasOpen) {
        this.resetNonce.update((n) => n + 1);
      }
      wasOpen = isOpen;
    });
  }

  protected onApply(): void {
    const criteria = this.filtersPanel?.validateAndCollect();
    if (!criteria) {
      return;
    }
    this.applyFilters.emit(criteria);
    this.openChange.emit(false);
  }

  protected onClear(): void {
    this.filtersPanel?.clearDraftInputs();
    this.clearFilters.emit();
    this.openChange.emit(false);
  }
}

