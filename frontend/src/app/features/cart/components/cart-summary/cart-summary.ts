import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { FREE_SHIPPING_THRESHOLD, STANDARD_SHIPPING_FEE } from '../../data/cart.model';

@Component({
  selector: 'app-cart-summary',
  standalone: true,
  imports: [CurrencyPipe, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './cart-summary.html',
  styleUrl: './cart-summary.scss',
})
export class CartSummary {
  readonly subtotal = input.required<number>();
  readonly totalItems = input.required<number>();
  readonly busy = input<boolean>(false);

  protected readonly qualifiesFreeShipping = computed(
    () => this.subtotal() >= FREE_SHIPPING_THRESHOLD,
  );
  protected readonly freeShippingThreshold = FREE_SHIPPING_THRESHOLD;
  protected readonly standardShippingFee = STANDARD_SHIPPING_FEE;
}
