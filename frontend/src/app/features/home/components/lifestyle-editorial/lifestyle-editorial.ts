import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductCard } from '../../../../shared/commerce/product-card/product-card';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { CategoryStore } from '../../../catalog/data/category.store';
import { HomeCatalogStore } from '../../data/home-catalog.store';

@Component({
  selector: 'app-lifestyle-editorial',
  standalone: true,
  imports: [RouterLink, ProductCard, Skeleton, ErrorState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './lifestyle-editorial.html',
  styleUrl: './lifestyle-editorial.scss',
})
export class LifestyleEditorial {
  protected readonly homeCatalog = inject(HomeCatalogStore);
  private readonly categoryStore = inject(CategoryStore);

  protected readonly studyCategoryQuery = computed(() => {
    const books = this.categoryStore
      .activeCategories()
      .find((c) => c.name.trim().toLowerCase() === 'books');
    return books ? { categoryId: books.id } : null;
  });
}
