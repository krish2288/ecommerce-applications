import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto, OrderItemReservationStatus } from '../../../orders/data/order.model';
import {
  describeItemReservationStatus,
  OrderComparisonResult,
  PaymentEligibilityResult,
} from '../../../orders/data/order-status.utils';

@Component({
  selector: 'app-authoritative-order-summary',
  standalone: true,
  imports: [CurrencyPipe, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './authoritative-order-summary.html',
  styleUrl: './authoritative-order-summary.scss',
})
export class AuthoritativeOrderSummary {
  readonly order = input.required<OrderDto>();
  readonly comparison = input<OrderComparisonResult | null>(null);
  readonly comparisonMissing = input<boolean>(false);
  readonly baselineReviewConfirmed = input<boolean>(false);
  readonly paymentEligibility = input.required<PaymentEligibilityResult>();
  readonly amountChangeAcknowledged = input<boolean>(false);
  readonly proceedingToPayment = input<boolean>(false);

  readonly acknowledgeAmountChange = output<void>();
  readonly confirmBaselineReview = output<void>();
  readonly proceedToPayment = output<void>();

  protected itemStatusLabel(status: OrderItemReservationStatus): string {
    return describeItemReservationStatus(status);
  }

  protected itemStatusTone(status: OrderItemReservationStatus): string {
    switch (status) {
      case 'RESERVED':
      case 'CONFIRMED':
        return 'order-item-badge--success';
      case 'FAILED':
      case 'RELEASED':
        return 'order-item-badge--error';
      default:
        return 'order-item-badge--pending';
    }
  }
}
