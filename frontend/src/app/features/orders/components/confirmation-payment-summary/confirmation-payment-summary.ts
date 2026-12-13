import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PaymentDto } from '../../../payments/data/payment.model';
import { describePaymentMethodLabel } from '../../../payments/data/payment-status.utils';
import { OrderConfirmationEvaluation } from '../../data/order-confirmation.model';
import { OrderDto } from '../../data/order.model';

@Component({
  selector: 'app-confirmation-payment-summary',
  standalone: true,
  imports: [CurrencyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './confirmation-payment-summary.html',
  styleUrl: './confirmation-payment-summary.scss',
})
export class ConfirmationPaymentSummary {
  readonly order = input.required<OrderDto>();
  readonly payment = input<PaymentDto | null>(null);
  readonly evaluation = input.required<OrderConfirmationEvaluation>();

  protected readonly methodLabel = computed(() => {
    const p = this.payment();
    return p ? describePaymentMethodLabel(p.paymentMethod) : null;
  });

  protected readonly hasRefundActivity = computed(() => {
    const p = this.payment();
    const m = this.evaluation().monetary;
    return Boolean(p && (m.refundedAmount > 0 || p.refunds.length > 0));
  });

  protected readonly isFailedAttempt = computed(() => {
    const p = this.payment();
    return this.evaluation().kind === 'failed' || p?.status === 'FAILED';
  });

  protected readonly isUnconfirmedAttempt = computed(() => {
    const p = this.payment();
    return (
      this.evaluation().kind === 'unknown-or-processing' ||
      p?.status === 'UNKNOWN' ||
      p?.status === 'INITIATED' ||
      p?.status === 'PENDING' ||
      p?.status === 'PROCESSING'
    );
  });
}
