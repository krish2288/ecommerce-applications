import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import {
  describeInventoryStatus,
  describeOrderStatus,
  describePaymentStatus,
} from '../../../orders/data/order-status.utils';
import { OrderSubmissionState } from '../../data/order-submission.model';

@Component({
  selector: 'app-reservation-status',
  standalone: true,
  imports: [RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reservation-status.html',
  styleUrl: './reservation-status.scss',
})
export class ReservationStatus {
  readonly order = input.required<OrderDto>();
  readonly submissionState = input.required<OrderSubmissionState>();
  readonly pollingOutcome = input<'idle' | 'active' | 'terminal' | 'timed-out' | 'status-unavailable'>('idle');
  readonly statusMessage = input<string | null>(null);
  readonly canCancel = input<boolean>(false);
  readonly isCancelling = input<boolean>(false);

  readonly refreshStatus = output<void>();
  readonly cancelOrder = output<void>();

  protected readonly toneClass = computed(() => {
    const state = this.submissionState();
    if (state === 'payment-ready' || state === 'reservation-confirmed') {
      return 'res-card--success';
    }
    if (state === 'reservation-failed' || state === 'cancelled') {
      return 'res-card--error';
    }
    if (state === 'reservation-status-unavailable' || this.pollingOutcome() === 'timed-out') {
      return 'res-card--warning';
    }
    return 'res-card--pending';
  });

  protected readonly headline = computed(() => {
    const ord = this.order();
    const state = this.submissionState();
    if (ord.orderStatus === 'CANCELLED') {
      return 'Order Cancelled';
    }
    if (ord.orderStatus === 'FAILED' || ord.inventoryStatus === 'FAILED') {
      return 'Inventory Reservation Failed';
    }
    if (state === 'reservation-status-unavailable') {
      return 'Reservation Status Temporarily Unavailable';
    }
    if (this.pollingOutcome() === 'timed-out') {
      return 'Reservation Confirmation Delayed';
    }
    if (ord.inventoryStatus === 'RESERVED') {
      return ord.orderStatus === 'CONFIRMED' || ord.paymentStatus === 'COMPLETED'
        ? 'Order Confirmed & Stock Reserved'
        : 'Inventory Reserved — Ready for Payment';
    }
    if (ord.inventoryStatus === 'PARTIALLY_RESERVED') {
      return 'Partial Inventory Reservation in Progress';
    }
    return 'Confirming Inventory Reservation';
  });

  protected readonly summaryCopy = computed(() => {
    const ord = this.order();
    if (this.statusMessage()) {
      return this.statusMessage()!;
    }
    if (ord.inventoryStatus === 'RESERVED') {
      return 'Stock has been locked across all ordered items. Payment can now proceed safely.';
    }
    if (ord.inventoryStatus === 'PARTIALLY_RESERVED') {
      return 'Some items are reserved while remaining product reservations are still settling. Payment remains locked until all items confirm.';
    }
    if (ord.inventoryStatus === 'PENDING') {
      return 'Your order is saved. Checking live warehouse reservation confirmation across your items.';
    }
    return 'Review the authoritative order and stock statuses below.';
  });

  protected readonly orderStatusLabel = computed(() => describeOrderStatus(this.order().orderStatus));
  protected readonly inventoryStatusLabel = computed(() =>
    describeInventoryStatus(this.order().inventoryStatus),
  );
  protected readonly paymentStatusLabel = computed(() =>
    describePaymentStatus(this.order().paymentStatus),
  );

  protected readonly announcementText = computed(
    () => `${this.headline()}. ${this.orderStatusLabel()}. ${this.inventoryStatusLabel()}.`,
  );
}
