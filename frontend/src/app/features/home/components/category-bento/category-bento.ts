import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CategoryStore } from '../../../catalog/data/category.store';
import {
  PRODUCT_FALLBACK_IMAGE,
  resolveCategoryImage,
} from '../../../catalog/data/product.model';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';

@Component({
  selector: 'app-category-bento',
  standalone: true,
  imports: [RouterLink, Skeleton, ErrorState, EmptyState, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './category-bento.html',
  styleUrl: './category-bento.scss',
})
export class CategoryBento {
  protected readonly categoryStore = inject(CategoryStore);

  protected readonly fallbackImage = PRODUCT_FALLBACK_IMAGE;

  protected readonly featureCategories = computed(() =>
    this.categoryStore.activeCategories().slice(0, 3),
  );

  protected readonly compactCategories = computed(() =>
    this.categoryStore.activeCategories().slice(3),
  );

  protected readonly departmentCountText = computed(() => {
    const count = this.categoryStore.activeCategories().length;
    if (count === 0) {
      return null;
    }
    return count === 1 ? '1 active department' : `${count} curated departments`;
  });

  protected categoryImage(name: string): string {
    return resolveCategoryImage(name) ?? this.fallbackImage;
  }

  protected hasCustomImage(name: string): boolean {
    return resolveCategoryImage(name) !== null;
  }

  protected retryLoad(): void {
    this.categoryStore.loadCategories(true);
  }
}
