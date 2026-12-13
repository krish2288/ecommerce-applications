import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PaymentDto } from '../../../payments/data/payment.model';
import {
  describeInventoryStatus,
  describeOrderStatus,
  describePaymentStatus,
} from '../../data/order-status.utils';
import { OrderDto } from '../../data/order.model';

@Component({
  selector: 'app-confirmation-shipping-summary',
  standalone: true,
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './confirmation-shipping-summary.html',
  styleUrl: './confirmation-shipping-summary.scss',
})
export class ConfirmationShippingSummary {
  readonly order = input.required<OrderDto>();
  readonly payment = input<PaymentDto | null>(null);

  protected readonly hasAddress = computed(() => Boolean(this.order().shippingAddress?.trim()));

  protected readonly orderStatusText = computed(() =>
    describeOrderStatus(this.order().orderStatus),
  );

  protected readonly paymentStatusText = computed(() => {
    const ord = this.order();
    const pay = this.payment();
    if (pay?.status === 'COMPLETED' && ord.paymentStatus === 'PENDING') {
      return 'Payment recorded — order synchronization pending';
    }
    if (pay?.status === 'UNKNOWN' || ord.paymentClaimStatus === 'UNKNOWN') {
      return 'Outcome unconfirmed — pending reconciliation';
    }
    if (
      (pay?.status === 'INITIATED' || pay?.status === 'PENDING' || pay?.status === 'PROCESSING') &&
      ord.paymentStatus === 'PENDING'
    ) {
      return 'Payment attempt in progress';
    }
    return describePaymentStatus(ord.paymentStatus);
  });

  protected readonly inventoryStatusText = computed(() =>
    describeInventoryStatus(this.order().inventoryStatus),
  );
}
