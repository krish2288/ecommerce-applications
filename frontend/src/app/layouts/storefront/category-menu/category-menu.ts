import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { CategoryStore } from '../../../features/catalog/data/category.store';
import { Button } from '../../../shared/ui/button/button';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

interface ActiveCatalogFilter {
  readonly isCatalogPath: boolean;
  readonly categoryId: string | null;
}

@Component({
  selector: 'app-category-menu',
  standalone: true,
  imports: [RouterLink, Skeleton, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './category-menu.html',
  styleUrl: './category-menu.scss',
})
export class CategoryMenu {
  protected readonly categoryStore = inject(CategoryStore);
  private readonly router = inject(Router);

  private readonly activeRouteState = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      startWith(null),
      map((): ActiveCatalogFilter => {
        const tree = this.router.parseUrl(this.router.url);
        const primarySegments = tree.root.children['primary']?.segments.map((s) => s.path) ?? [];
        const isCatalogPath =
          primarySegments.length === 1 && primarySegments[0] === 'catalog';
        const rawCategory = tree.queryParams['categoryId'];
        return {
          isCatalogPath,
          categoryId: typeof rawCategory === 'string' && rawCategory.trim() ? rawCategory.trim() : null,
        };
      }),
    ),
    {
      initialValue: { isCatalogPath: false, categoryId: null },
    },
  );

  protected readonly skeletonPlaceholders = [1, 2, 3, 4, 5, 6] as const;

  protected readonly isAllActive = computed(() => {
    const state = this.activeRouteState();
    return state.isCatalogPath && state.categoryId === null;
  });

  protected isCategoryActive(categoryId: number): boolean {
    const state = this.activeRouteState();
    return state.isCatalogPath && state.categoryId === String(categoryId);
  }

  protected retryLoad(): void {
    this.categoryStore.loadCategories(true);
  }
}
