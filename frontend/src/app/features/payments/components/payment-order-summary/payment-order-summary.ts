import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import { CombinedPaymentGateState } from '../../data/payment-status.utils';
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
}
