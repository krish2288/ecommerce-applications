import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthStore } from '../../../core/auth/auth.store';
import { CartItemRow } from '../../../features/cart/components/cart-item/cart-item';
import { CartActionsService } from '../../../features/cart/data/cart-actions.service';
import { CartItemDto, FREE_SHIPPING_THRESHOLD, STANDARD_SHIPPING_FEE } from '../../../features/cart/data/cart.model';
import { CartStore } from '../../../features/cart/data/cart.store';
import { Button } from '../../../shared/ui/button/button';
import { Drawer } from '../../../shared/ui/drawer/drawer';
import { EmptyState } from '../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../shared/ui/error-state/error-state';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';

@Component({
  selector: 'app-cart-drawer',
  standalone: true,
  imports: [
    CurrencyPipe,
    RouterLink,
    Drawer,
    Button,
    EmptyState,
    ErrorState,
    Skeleton,
    CartItemRow,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cart-drawer.html',
  styleUrl: './cart-drawer.scss',
})
export class CartDrawer {
  protected readonly authStore = inject(AuthStore);
  protected readonly cartStore = inject(CartStore);
  private readonly cartActions = inject(CartActionsService);
  private readonly router = inject(Router);

  readonly open = input<boolean>(false);
  readonly openChange = output<boolean>();

  protected readonly skeletonPlaceholders = [1, 2, 3] as const;
  protected readonly freeShippingThreshold = FREE_SHIPPING_THRESHOLD;
  protected readonly standardShippingFee = STANDARD_SHIPPING_FEE;

  protected readonly cartCurrency = computed(() =>
    (this.cartStore.cart()?.currency ?? 'INR').trim().toUpperCase() || 'INR',
  );
  protected readonly hasLegacyCurrencyMismatch = computed(
    () => this.cartStore.items().length > 0 && this.cartCurrency() !== 'INR',
  );

  protected readonly canProceedToCheckout = computed(
    () =>
      this.authStore.isAuthenticated() &&
      this.cartStore.status() === 'loaded' &&
      !this.cartStore.hasError() &&
      !this.cartStore.isMutating() &&
      !this.cartStore.isUncertain() &&
      !this.hasLegacyCurrencyMismatch() &&
      this.cartStore.items().length > 0,
  );

  protected readonly drawerDescription = computed(() => {
    if (!this.authStore.isAuthenticated()) {
      return 'Sign in to inspect your server-synchronized shopping bag.';
    }
    if (this.cartStore.hasError()) {
      return 'Shopping bag status requires attention.';
    }
    const count = this.cartStore.totalItems();
    if (count === null) {
      return 'Loading your saved shopping bag.';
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

  protected proceedToCheckout(): void {
    if (!this.canProceedToCheckout()) {
      return;
    }
    this.closeDrawer();
    void this.router.navigate(['/checkout']);
  }

  protected onQuantityCommit(event: {
    readonly item: CartItemDto;
    readonly quantity: number;
  }): void {
    void this.cartActions.updateItemQuantity(event.item, event.quantity);
  }

  protected onRemoveItem(item: CartItemDto): void {
    void this.cartActions.removeItem(item);
  }
}
