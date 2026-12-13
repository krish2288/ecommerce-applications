import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Icon } from '../../../../shared/ui/icon/icon';
import { OrderDetailPaymentPresentation } from '../../data/order-detail.model';

@Component({
  selector: 'app-order-detail-payment',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-detail-payment.html',
  styleUrl: './order-detail-payment.scss',
})
export class OrderDetailPayment {
  readonly presentation = input.required<OrderDetailPaymentPresentation>();
}
