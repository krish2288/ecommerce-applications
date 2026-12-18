import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';
import { Button } from '../../../../shared/ui/button/button';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { CartEmptyState } from '../../components/cart-empty-state/cart-empty-state';
import { CartItemRow } from '../../components/cart-item/cart-item';
import { CartSummary } from '../../components/cart-summary/cart-summary';
import { CartActionsService } from '../../data/cart-actions.service';
import {
  CartItemDto,
  FREE_SHIPPING_THRESHOLD,
  STANDARD_SHIPPING_FEE,
} from '../../data/cart.model';
import { CartStore } from '../../data/cart.store';

@Component({
  selector: 'app-cart-page',
  standalone: true,
  imports: [
    CurrencyPipe,
    RouterLink,
    Breadcrumb,
    Button,
    ErrorState,
    Icon,
    Skeleton,
    CartItemRow,
    CartSummary,
    CartEmptyState,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cart.html',
  styleUrl: './cart.scss',
})
export class CartPage implements OnInit {
  protected readonly cartStore = inject(CartStore);
  private readonly cartActions = inject(CartActionsService);
  private readonly router = inject(Router);

  protected readonly cartCurrency = computed(() =>
    (this.cartStore.cart()?.currency ?? 'INR').trim().toUpperCase() || 'INR',
  );
  protected readonly hasLegacyCurrencyMismatch = computed(
    () => this.cartStore.items().length > 0 && this.cartCurrency() !== 'INR',
  );

  protected readonly canCheckout = computed(
    () =>
      this.cartStore.status() === 'loaded' &&
      !this.cartStore.hasError() &&
      !this.cartStore.isMutating() &&
      !this.cartStore.isUncertain() &&
      !this.hasLegacyCurrencyMismatch() &&
      this.cartStore.items().length > 0,
  );

  protected readonly freeShippingThreshold = FREE_SHIPPING_THRESHOLD;
  protected readonly standardShippingFee = STANDARD_SHIPPING_FEE;
  protected readonly skeletonPlaceholders = [1, 2] as const;

  protected readonly breadcrumbs: readonly BreadcrumbItem[] = [
    { label: 'Home', route: '/' },
    { label: 'Shopping Bag' },
  ];

  protected readonly itemCountLabel = computed(() => {
    const count = this.cartStore.totalItems();
    if (count === null) {
      return '';
    }
    return count === 1 ? '1 item' : `${count} items`;
  });

  protected readonly qualifiesFreeShipping = computed(
    () => this.cartStore.subtotal() >= FREE_SHIPPING_THRESHOLD,
  );

  protected readonly amountRemainingForFreeShipping = computed(() =>
    Math.max(0, FREE_SHIPPING_THRESHOLD - this.cartStore.subtotal()),
  );

  ngOnInit(): void {
    this.cartStore.refresh({ silentIfLoaded: true });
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

  protected onClearBag(): void {
    void this.cartActions.clearBagWithConfirm();
  }

  protected retryLoad(): void {
    this.cartStore.refresh();
  }

  protected continueShopping(): void {
    void this.router.navigate(['/catalog']);
  }

  protected proceedToCheckout(): void {
    if (!this.canCheckout()) {
      return;
    }
    void this.router.navigate(['/checkout']);
  }
}
