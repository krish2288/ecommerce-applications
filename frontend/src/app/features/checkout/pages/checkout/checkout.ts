import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { CheckoutItems } from '../../components/checkout-items/checkout-items';
import { CheckoutProgress } from '../../components/checkout-progress/checkout-progress';
import { CheckoutSummary } from '../../components/checkout-summary/checkout-summary';
import { ShippingAddressForm } from '../../components/shipping-address-form/shipping-address-form';
import { parseCheckoutRouteIntent } from '../../data/checkout-query.utils';
import { CheckoutStore } from '../../data/checkout.store';

@Component({
  selector: 'app-checkout-page',
  standalone: true,
  imports: [
    RouterLink,
    Button,
    EmptyState,
    ErrorState,
    Icon,
    Skeleton,
    CheckoutProgress,
    ShippingAddressForm,
    CheckoutItems,
    CheckoutSummary,
  ],
  providers: [CheckoutStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkout.html',
  styleUrl: './checkout.scss',
})
export class CheckoutPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly store = inject(CheckoutStore);

  protected readonly buyNowProductId = computed(() => {
    const intent = this.store.intent();
    return intent.mode === 'buyNow' ? intent.productId : null;
  });

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const intent = parseCheckoutRouteIntent(params);
      this.store.loadIntent(intent);
    });
  }

  protected onAddressStateChange(event: {
    readonly valid: boolean;
    readonly serializedAddress: string;
  }): void {
    this.store.updateShippingAddressState(event.valid, event.serializedAddress);
  }

  protected goToBag(): void {
    void this.router.navigateByUrl('/cart');
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
