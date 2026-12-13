import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import {
  CombinedPaymentGateState,
  describePaymentMethodLabel,
} from '../../data/payment-status.utils';
import { PaymentSubmissionState } from '../../data/payment-submission.model';
import { SupportedPaymentMethod } from '../../data/payment.model';

@Component({
  selector: 'app-payment-order-summary',
  standalone: true,
  imports: [CurrencyPipe, RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-order-summary.html',
  styleUrl: './payment-order-summary.scss',
})
export class PaymentOrderSummary {
  readonly order = input.required<OrderDto>();
  readonly gateState = input.required<CombinedPaymentGateState>();
  readonly selectedMethod = input.required<SupportedPaymentMethod>();
  readonly canPay = input<boolean>(false);
  readonly submitting = input<boolean>(false);
  readonly submissionState = input<PaymentSubmissionState>('idle');
  readonly confirmationReady = input<boolean>(false);

  readonly payPressed = output<void>();

  protected readonly methodDisplay = computed(() =>
    describePaymentMethodLabel(this.selectedMethod()),
  );

  protected readonly showConfirmationCta = computed(
    () =>
      this.confirmationReady() ||
      this.submissionState() === 'payment-completed',
  );

  protected onPayClick(): void {
    if (this.canPay() && !this.submitting()) {
      this.payPressed.emit();
    }
  }
}
