import { ChangeDetectionStrategy, Component, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { OrderCancellationStateCard } from '../../components/order-cancellation-state/order-cancellation-state';
import { OrderDetailHeader } from '../../components/order-detail-header/order-detail-header';
import { OrderDetailItems } from '../../components/order-detail-items/order-detail-items';
import { OrderDetailPayment } from '../../components/order-detail-payment/order-detail-payment';
import { OrderDetailShipping } from '../../components/order-detail-shipping/order-detail-shipping';
import { OrderLifecycleTimeline } from '../../components/order-lifecycle-timeline/order-lifecycle-timeline';
import { OrderCancellationState } from '../../data/order-detail.model';
import { formatCurrencyAmount } from '../../../../core/utils/monetary.utils';
import { OrderDetailStore } from '../../data/order-detail.store';
import {
  ALLOWED_ORDER_HISTORY_SIZES,
  AllowedOrderHistorySize,
  OrderHistoryQuery,
} from '../../data/order-history.model';

function parseReturnOrdersQuery(state: unknown): OrderHistoryQuery | null {
  if (!state || typeof state !== 'object') {
    return null;
  }
  const raw = (state as { returnOrdersQuery?: unknown }).returnOrdersQuery;
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as { page?: unknown; size?: unknown };
  if (
    typeof candidate.page !== 'number' ||
    !Number.isSafeInteger(candidate.page) ||
    candidate.page < 0
  ) {
    return null;
  }
  if (
    typeof candidate.size !== 'number' ||
    !(ALLOWED_ORDER_HISTORY_SIZES as readonly number[]).includes(candidate.size)
  ) {
    return null;
  }
  return {
    page: candidate.page,
    size: candidate.size as AllowedOrderHistorySize,
  };
}

@Component({
  selector: 'app-order-detail-page',
  standalone: true,
  imports: [
    EmptyState,
    ErrorState,
    Skeleton,
    OrderDetailHeader,
    OrderLifecycleTimeline,
    OrderDetailItems,
    OrderDetailPayment,
    OrderDetailShipping,
    OrderCancellationStateCard,
  ],
  providers: [OrderDetailStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-detail.html',
  styleUrl: './order-detail.scss',
})
export class OrderDetailPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(OrderDetailStore);
  private lastTrackedOrderId: number | null = null;
  private lastTrackedCancellationState: OrderCancellationState | null = null;

  protected readonly returnOrdersQuery = signal<OrderHistoryQuery | null>(
    parseReturnOrdersQuery(
      this.router.currentNavigation()?.extras.state ?? globalThis.history?.state,
    ),
  );

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.returnOrdersQuery.set(
        parseReturnOrdersQuery(
          this.router.currentNavigation()?.extras.state ?? globalThis.history?.state,
        ),
      );
      this.store.loadOrder(params.get('id'));
    });

    effect(() => {
      const orderId = this.store.orderId();
      const state = this.store.cancellationState();

      untracked(() => {
        if (orderId !== this.lastTrackedOrderId && this.lastTrackedOrderId !== null) {
          this.toast.dismissByDedupeKey?.(`order-cancel-unconfirmed-${this.lastTrackedOrderId}`);
          this.lastTrackedCancellationState = null;
        }

        if (orderId !== null) {
          const isCancelledTerminal =
            state === 'cancelled-released' ||
            state === 'cancelled-release-pending' ||
            state === 'cancelled-inventory-failed';
          if (isCancelledTerminal) {
            this.toast.dismissByDedupeKey?.(`order-cancel-unconfirmed-${orderId}`);
            if (this.lastTrackedCancellationState === 'cancellation-unconfirmed') {
              this.toast.info(
                'Order cancelled',
                'Authoritative refresh confirmed this order is cancelled.',
                { dedupeKey: `order-cancelled-${orderId}` },
              );
            }
          }
        }

        this.lastTrackedOrderId = orderId;
        this.lastTrackedCancellationState = state;
      });
    });
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected goToOrders(): void {
    const query = this.returnOrdersQuery();
    void this.router.navigate(
      ['/account/orders'],
      query ? { queryParams: { page: query.page, size: query.size } } : undefined,
    );
  }

  protected async onCancelOrderRequested(): Promise<void> {
    const order = this.store.order();
    if (!order || !this.store.cancellationEligibility().eligible) {
      return;
    }

    this.store.markConfirming();
    const formattedTotal = formatCurrencyAmount(order.finalAmount, order.currency ?? 'INR');

    const confirmed = await firstValueFrom(
      this.confirmDialog.confirm({
        title: `Cancel unpaid order ${order.orderNumber}?`,
        message: `Order total: ${formattedTotal}. Cancelling this unpaid order requests backend release of reserved inventory and permanently closes the order. No refund is issued because this order has not been paid, and items are not returned to your shopping bag.`,
        variant: 'destructive',
        confirmLabel: 'Confirm Cancellation',
        cancelLabel: 'Keep Order',
      }),
    );

    if (!confirmed) {
      this.store.cancelConfirmationDialog();
      return;
    }

    // Re-check eligibility in case state updated while confirmation dialog was open.
    const currentOrder = this.store.order();
    if (!currentOrder || currentOrder.id !== order.id || !this.store.cancellationEligibility().eligible) {
      this.store.cancelConfirmationDialog();
      this.toast.error(
        'Cancellation unavailable',
        this.store.cancellationEligibility().blockingReason ??
          'Order status changed while the confirmation dialog was open.',
      );
      return;
    }

    const result = await this.store.executeConfirmedCancellation();
    if (result.ok) {
      this.toast.dismissByDedupeKey?.(`order-cancel-unconfirmed-${order.id}`);
      this.toast.info(
        'Order cancelled',
        result.state === 'cancelled-released'
          ? 'Cancellation recorded and reservation release updated.'
          : result.state === 'cancelled-inventory-failed'
            ? 'Cancellation recorded; inventory reports Stock Unavailable.'
            : 'Cancellation recorded; monitoring inventory release.',
        { dedupeKey: `order-cancelled-${order.id}` },
      );
    } else if (result.state === 'cancellation-unconfirmed') {
      this.toast.warning(
        'Cancellation unconfirmed',
        result.message ?? 'Refresh order status before retrying.',
        { dedupeKey: `order-cancel-unconfirmed-${order.id}` },
      );
    } else if (result.message) {
      this.toast.error('Cancellation not completed', result.message);
    }
  }
}
