import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import {
  CheckoutLineItem,
  CheckoutPricingEstimate,
} from '../../data/checkout.model';

@Component({
  selector: 'app-checkout-summary',
  standalone: true,
  imports: [CurrencyPipe, RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkout-summary.html',
  styleUrl: './checkout-summary.scss',
})
export class CheckoutSummary {
  readonly items = input.required<readonly CheckoutLineItem[]>();
  readonly estimate = input<CheckoutPricingEstimate | null>(null);
  readonly isBuyNow = input<boolean>(false);
  readonly buyNowProductId = input<number | null>(null);
  readonly hasBlockingIssues = input<boolean>(false);
  readonly hasPriceChanges = input<boolean>(false);
  readonly priceChangesAcknowledged = input<boolean>(false);
  readonly addressValid = input<boolean>(false);
  readonly cartNeedsRevalidation = input<boolean>(false);
  readonly isReady = input<boolean>(false);

  protected readonly readinessReason = computed(() => {
    if (this.cartNeedsRevalidation()) {
      return 'Shopping bag changed — revalidate items before proceeding.';
    }
    if (this.hasBlockingIssues()) {
      return 'Resolve product or stock availability issues first.';
    }
    if (this.hasPriceChanges() && !this.priceChangesAcknowledged()) {
      return 'Acknowledge updated product prices before proceeding.';
    }
    if (!this.addressValid()) {
      return 'Complete all required shipping address fields to prepare your order.';
    }
    if (this.isReady()) {
      return 'Shipping address format, live prices, and stock checks are ready. Order placement activates in Phase 9.8.3.';
    }
    return 'Review all checkout details above.';
  });

  protected readonly backLabel = computed(() =>
    this.isBuyNow() ? 'Back to Product' : 'Back to Shopping Bag',
  );
}
