import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { AuthoritativeOrderSummary } from '../../components/authoritative-order-summary/authoritative-order-summary';
import { CheckoutProgress } from '../../components/checkout-progress/checkout-progress';
import { ReservationStatus } from '../../components/reservation-status/reservation-status';
import { OrderSubmissionStore } from '../../data/order-submission.store';

@Component({
  selector: 'app-order-review-page',
  standalone: true,
  imports: [
    RouterLink,
    EmptyState,
    ErrorState,
    Icon,
    Skeleton,
    CheckoutProgress,
    ReservationStatus,
    AuthoritativeOrderSummary,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-review.html',
  styleUrl: './order-review.scss',
})
export class OrderReviewPage implements OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);
  protected readonly submissionStore = inject(OrderSubmissionStore);

  private currentOrderId: number | null = null;

  protected readonly pageTitle = computed(() => {
    const ord = this.submissionStore.orderView()?.order;
    if (!ord) {
      return 'Order Status & Reservation';
    }
    if (ord.orderStatus === 'CANCELLED') {
      return `Order ${ord.orderNumber} Cancelled`;
    }
    if (ord.orderStatus === 'FAILED' || ord.inventoryStatus === 'FAILED') {
      return `Order ${ord.orderNumber} Requires Attention`;
    }
    if (ord.inventoryStatus === 'RESERVED') {
      return `Order ${ord.orderNumber} Reserved`;
    }
    return `Order ${ord.orderNumber} — Confirming Stock`;
  });

  protected readonly progressStep = computed<1 | 2 | 3 | 4>(() => 2);

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const raw = params.get('orderId')?.trim() ?? '';
      const parsed = /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        this.currentOrderId = null;
        this.submissionStore.loadOrderForReview(0);
        return;
      }
      this.currentOrderId = parsed;
      this.submissionStore.loadOrderForReview(parsed);
    });
  }

  ngOnDestroy(): void {
    this.submissionStore.stopOrderReview();
  }

  protected onRefreshStatus(): void {
    if (this.currentOrderId !== null) {
      this.submissionStore.refreshOrderStatus(this.currentOrderId);
    }
  }

  protected async onCancelUnpaidOrder(): Promise<void> {
    if (this.currentOrderId === null) {
      return;
    }
    const orderNumber = this.submissionStore.orderView()?.order.orderNumber ?? 'this order';
    const confirmed = await firstValueFrom(
      this.confirmDialog.confirm({
        title: `Cancel ${orderNumber}?`,
        message:
          'Cancelling this unpaid order releases any reserved inventory. Items converted from your shopping bag will not be automatically returned to your bag.',
        variant: 'destructive',
        confirmLabel: 'Cancel Order',
        cancelLabel: 'Keep Order',
      }),
    );
    if (!confirmed) {
      return;
    }

    const ok = await this.submissionStore.cancelUnpaidOrder(this.currentOrderId);
    if (ok) {
      this.toast.info('Order cancelled', 'Reserved inventory release requested.');
    }
  }

  protected async onProceedToPayment(): Promise<void> {
    const view = this.submissionStore.orderView();
    if (!view || !view.paymentEligibility.eligible || this.submissionStore.proceedingToPayment()) {
      return;
    }
    const result = await this.submissionStore.verifyPaymentHandoffEligibility(view.order.id);
    if (!result.eligible) {
      this.toast.error(
        'Payment cannot proceed',
        result.blockingReason ?? 'Order status changed and is not currently eligible for payment.',
      );
      return;
    }
    void this.router.navigate(['/checkout/payment', view.order.id]);
  }

  protected goToBag(): void {
    void this.router.navigateByUrl('/cart');
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
