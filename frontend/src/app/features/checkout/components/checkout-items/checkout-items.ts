import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { Button } from '../../../../shared/ui/button/button';
import { resolveProductMedia } from '../../../catalog/data/product.model';
import {
  CHECKOUT_FREE_SHIPPING_THRESHOLD,
  CHECKOUT_STANDARD_SHIPPING_FEE,
  CheckoutLineItem,
  CheckoutPricingEstimate,
} from '../../data/checkout.model';

@Component({
  selector: 'app-checkout-items',
  standalone: true,
  imports: [CurrencyPipe, RouterLink, ProductImage, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkout-items.html',
  styleUrl: './checkout-items.scss',
})
export class CheckoutItems {
  readonly items = input.required<readonly CheckoutLineItem[]>();
  readonly isBuyNow = input<boolean>(false);
  readonly pricingEstimate = input<CheckoutPricingEstimate | null>(null);
  readonly hasPriceChanges = input<boolean>(false);
  readonly priceChangesAcknowledged = input<boolean>(false);
  readonly hasServiceError = input<boolean>(false);

  readonly acknowledgePriceChanges = output<void>();
  readonly retryValidation = output<void>();

  protected readonly freeThreshold = CHECKOUT_FREE_SHIPPING_THRESHOLD;
  protected readonly standardShippingFee = CHECKOUT_STANDARD_SHIPPING_FEE;

  protected readonly sectionSubtitle = computed(() =>
    this.isBuyNow()
      ? 'Direct Buy Now selection. Your existing shopping bag remains separate and untouched.'
      : 'Items validated from your shopping bag with live catalog prices and stock status.',
  );

  protected mediaSrc(item: CheckoutLineItem): string {
    return resolveProductMedia({ sku: item.sku, imageUrl: item.imageUrl }).src;
  }
}
