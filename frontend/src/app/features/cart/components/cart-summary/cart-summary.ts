import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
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
  readonly currency = input<string>('INR');
  readonly busy = input<boolean>(false);
  readonly canCheckout = input<boolean>(true);

  readonly proceedToCheckout = output<void>();

  protected readonly qualifiesFreeShipping = computed(
    () => this.subtotal() >= FREE_SHIPPING_THRESHOLD,
  );
  protected readonly freeShippingThreshold = FREE_SHIPPING_THRESHOLD;
  protected readonly standardShippingFee = STANDARD_SHIPPING_FEE;
}
