import { CurrencyPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { QuantitySelector } from '../../../../shared/commerce/quantity-selector/quantity-selector';
import { Button } from '../../../../shared/ui/button/button';
import {
  CART_MAX_ITEM_QUANTITY,
  CartItemDto,
  resolveCartItemMedia,
} from '../../data/cart.model';

@Component({
  selector: 'app-cart-item',
  standalone: true,
  imports: [CurrencyPipe, RouterLink, ProductImage, QuantitySelector, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cart-item.html',
  styleUrl: './cart-item.scss',
})
export class CartItemRow {
  readonly item = input.required<CartItemDto>();
  readonly mode = input<'page' | 'drawer'>('page');
  readonly currency = input<string>('INR');
  readonly busy = input<boolean>(false);

  readonly quantityCommit = output<{ readonly item: CartItemDto; readonly quantity: number }>();
  readonly removeRequested = output<CartItemDto>();
  readonly productNavigated = output<void>();

  protected readonly maxQuantity = CART_MAX_ITEM_QUANTITY;
  protected readonly media = computed(() => resolveCartItemMedia(this.item()));
  protected readonly removeLabel = computed(
    () => `Remove ${this.item().productName} from shopping bag`,
  );

  protected onQuantityChange(nextQuantity: number): void {
    const current = this.item();
    if (this.busy() || nextQuantity === current.quantity) {
      return;
    }
    this.quantityCommit.emit({ item: current, quantity: nextQuantity });
  }

  protected onRemove(): void {
    if (this.busy()) {
      return;
    }
    this.removeRequested.emit(this.item());
  }
}
