import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { CheckoutItems } from '../../components/checkout-items/checkout-items';
import { CheckoutProgress } from '../../components/checkout-progress/checkout-progress';
import { CheckoutSummary } from '../../components/checkout-summary/checkout-summary';
import { OrderPlacementState } from '../../components/order-placement-state/order-placement-state';
import { ShippingAddressForm } from '../../components/shipping-address-form/shipping-address-form';
import { parseCheckoutRouteIntent } from '../../data/checkout-query.utils';
import { CheckoutStore } from '../../data/checkout.store';
import { OrderSubmissionStore } from '../../data/order-submission.store';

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
    OrderPlacementState,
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
  private readonly confirmDialog = inject(ConfirmDialogService);
  protected readonly store = inject(CheckoutStore);
  protected readonly submissionStore = inject(OrderSubmissionStore);

  protected readonly buyNowProductId = computed(() => {
    const intent = this.store.intent();
    return intent.mode === 'buyNow' ? intent.productId : null;
  });

  protected readonly isSubmissionLocked = computed(
    () => this.submissionStore.isBusy() || this.submissionStore.hasUnresolvedAttempt(),
  );

  constructor() {
    this.submissionStore.restoreSavedAttemptForActiveCheckout();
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

  protected async onPlaceOrder(): Promise<void> {
    const submissionIntent = this.store.submissionIntentPreview();
    const estimate = this.store.pricingEstimate();
    const items = this.store.items();
    if (!submissionIntent || !estimate || items.length === 0) {
      return;
    }

    const outcome = await this.submissionStore.placeOrder(submissionIntent, items, estimate);
    if (outcome.reason === 'precheck-drift') {
      this.store.revalidate();
    }
  }

  protected onRetrySubmission(): void {
    void this.submissionStore.retryUnresolvedAttempt();
  }

  protected onLookupRecentOrders(): void {
    this.submissionStore.lookupRecentOrdersForRecovery();
  }

  protected onDiscardUnresolvedAttempt(): void {
    if (!this.submissionStore.canDiscardAttempt()) {
      return;
    }
    this.submissionStore.discardUnresolvedAttempt();
    this.store.revalidate();
  }

  protected async onAcknowledgeExpiredAttempt(): Promise<void> {
    const confirmed = await firstValueFrom(
      this.confirmDialog.confirm({
        title: 'Unlock new checkout after 30-minute expiry?',
        message:
          'Confirm you inspected Recent Orders and verified no earlier order was created before starting a new submission.',
        variant: 'standard',
        confirmLabel: 'Unlock Checkout',
        cancelLabel: 'Keep Locked',
      }),
    );
    if (confirmed && this.submissionStore.acknowledgeExpiredUnresolvedWarning()) {
      this.store.revalidate();
    }
  }

  protected goToBag(): void {
    void this.router.navigateByUrl('/cart');
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
