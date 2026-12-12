import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthStore } from '../../../core/auth/auth.store';
import { CartPreviewStore } from '../../../features/cart/data/cart-preview.store';
import { Drawer } from '../../../shared/ui/drawer/drawer';
import { EmptyState } from '../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../shared/ui/error-state/error-state';
import { Icon } from '../../../shared/ui/icon/icon';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

@Component({
  selector: 'app-cart-drawer',
  standalone: true,
  imports: [CurrencyPipe, RouterLink, Drawer, EmptyState, ErrorState, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cart-drawer.html',
  styleUrl: './cart-drawer.scss',
})
export class CartDrawer {
  protected readonly authStore = inject(AuthStore);
  protected readonly cartStore = inject(CartPreviewStore);
  private readonly router = inject(Router);

  readonly open = input<boolean>(false);
  readonly openChange = output<boolean>();

  protected readonly skeletonPlaceholders = [1, 2, 3] as const;

  protected readonly drawerDescription = computed(() => {
    if (!this.authStore.isAuthenticated()) {
      return 'Sign in to inspect your server-synchronized shopping bag.';
    }
    const count = this.cartStore.totalItems();
    if (count === null) {
      return 'Read-only preview of your current shopping bag.';
    }
    return count === 1 ? '1 item in your shopping bag.' : `${count} items in your shopping bag.`;
  });

  protected closeDrawer(): void {
    this.openChange.emit(false);
  }

  protected browseCatalog(): void {
    this.closeDrawer();
    void this.router.navigate(['/catalog']);
  }

  protected retryLoad(): void {
    this.cartStore.refresh();
  }
}
