import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { CategoryMutationRequest } from '../../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../../catalog/data/category.model';
import { AdminCategoryFormDrawer } from '../../components/admin-category-form-drawer/admin-category-form-drawer';
import { AdminCategoryTable } from '../../components/admin-category-table/admin-category-table';
import { AdminCategoryStore } from '../../data/admin-category.store';
import { filterCategoriesLocally } from '../../data/admin-category.utils';

@Component({
  selector: 'app-admin-categories-page',
  standalone: true,
  imports: [
    DatePipe,
    RouterLink,
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    Skeleton,
    AdminCategoryTable,
    AdminCategoryFormDrawer,
  ],
  providers: [AdminCategoryStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-categories.html',
  styleUrl: './admin-categories.scss',
})
export class AdminCategoriesPage {
  protected readonly store = inject(AdminCategoryStore);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);

  protected readonly searchKeyword = signal('');
  protected readonly hasLocalSearch = computed(() => this.searchKeyword().trim().length > 0);
  protected readonly filteredCategories = computed(() =>
    filterCategoriesLocally(this.store.categories(), this.searchKeyword()),
  );

  protected readonly isEmptyResults = computed(
    () =>
      this.store.listStatus() === 'loaded' && this.filteredCategories().length === 0,
  );

  protected readonly pageAmbiguousOutcome = computed(() => {
    const out = this.store.ambiguousOutcome();
    return out && this.store.drawerMode() === 'closed' ? out : null;
  });

  constructor() {
    this.store.loadCategories();
  }

  protected onClearSearch(): void {
    this.searchKeyword.set('');
  }

  protected onOpenCreate(): void {
    this.store.openCreateDrawer();
  }

  protected onEditRequested(category: CategoryDto): void {
    this.store.openEditDrawer(category.id);
  }

  protected onCreateSubmitted(payload: CategoryMutationRequest): void {
    this.store.createCategory(payload, (created) => {
      this.toast.success('Category created', `"${created.name}" is now ACTIVE across storefront and product menus.`);
    });
  }

  protected onUpdateSubmitted(event: {
    readonly id: number;
    readonly payload: CategoryMutationRequest;
    readonly baseline: CategoryDto;
  }): void {
    this.store.updateCategory(event.id, event.payload, event.baseline, (updated) => {
      this.toast.success('Category updated', `Saved changes for "${updated.name}".`);
    });
  }

  protected onDeactivateRequested(category: CategoryDto): void {
    if (this.store.isMutating()) {
      return;
    }

    this.store.fetchAuthoritativeTarget(category.id).subscribe((fresh) => {
      if (!fresh) {
        this.store.loadCategories(true);
        return;
      }
      if (String(fresh.status).toUpperCase() !== 'ACTIVE') {
        this.toast.info(
          'Already inactive',
          `Category "${fresh.name}" is currently ${fresh.status}.`,
        );
        this.store.loadCategories(true);
        return;
      }

      this.confirmDialog
        .confirm({
          title: 'Deactivate Category',
          message:
            `Deactivate "${fresh.name}" (ID #${fresh.id})? This performs a soft deletion (status changes to INACTIVE), removes the category from storefront navigation and active product forms, and rejects (400 CATEGORY_IN_USE) if any ACTIVE products still reference it. Inactive products do not block deactivation, and historical orders remain intact.`,
          confirmLabel: 'Deactivate Category',
          cancelLabel: 'Keep Category',
          variant: 'destructive',
        })
        .subscribe((confirmed) => {
          if (!confirmed) {
            return;
          }
          this.store.deactivateCategory(fresh, () => {
            this.toast.success(
              'Category deactivated',
              `"${fresh.name}" moved to INACTIVE status.`,
            );
          });
        });
    });
  }
}
