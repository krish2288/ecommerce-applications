import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ConfirmationHero } from '../../components/confirmation-hero/confirmation-hero';
import { ConfirmationOrderItems } from '../../components/confirmation-order-items/confirmation-order-items';
import { ConfirmationPaymentSummary } from '../../components/confirmation-payment-summary/confirmation-payment-summary';
import { ConfirmationProgress } from '../../components/confirmation-progress/confirmation-progress';
import { ConfirmationShippingSummary } from '../../components/confirmation-shipping-summary/confirmation-shipping-summary';
import { PaymentReceipt } from '../../components/payment-receipt/payment-receipt';
import { OrderConfirmationStore } from '../../data/order-confirmation.store';

@Component({
  selector: 'app-order-confirmation-page',
  standalone: true,
  imports: [
    RouterLink,
    EmptyState,
    ErrorState,
    Icon,
    Skeleton,
    ConfirmationProgress,
    ConfirmationHero,
    ConfirmationOrderItems,
    ConfirmationPaymentSummary,
    ConfirmationShippingSummary,
    PaymentReceipt,
  ],
  providers: [OrderConfirmationStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-confirmation.html',
  styleUrl: './order-confirmation.scss',
})
export class OrderConfirmationPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  protected readonly store = inject(OrderConfirmationStore);

  protected readonly paymentLink = computed(() => {
    const id = this.store.orderId();
    return id !== null ? ['/checkout/payment', id] : ['/cart'];
  });

  protected readonly showReceiptSection = computed(() => {
    const evalState = this.store.evaluation();
    return Boolean(evalState?.receiptPermitted && this.store.payment());
  });

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.store.loadConfirmation(params.get('orderId'));
    });
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected onPrintReceipt(): void {
    const evalState = this.store.evaluation();
    if (!evalState?.printPermitted) {
      return;
    }
    this.doc.defaultView?.print?.();
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }

  protected goToBag(): void {
    void this.router.navigateByUrl('/cart');
  }
}
