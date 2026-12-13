import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Icon } from '../../../../shared/ui/icon/icon';
import { PaymentHistoryCardViewModel, PaymentHistoryQuery } from '../../data/payment-history.model';

@Component({
  selector: 'app-payment-history-card',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-history-card.html',
  styleUrl: './payment-history-card.scss',
})
export class PaymentHistoryCard {
  readonly vm = input.required<PaymentHistoryCardViewModel>();
  readonly currentQuery = input<PaymentHistoryQuery | null>(null);
}
