import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import {
  PaymentAttentionNotice,
  PaymentHistoryBadge,
  PaymentHistoryQuery,
  PaymentMonetarySummary,
} from '../../data/payment-history.model';
import { PaymentDto } from '../../data/payment.model';

@Component({
  selector: 'app-payment-detail-header',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-detail-header.html',
  styleUrl: './payment-detail-header.scss',
})
export class PaymentDetailHeader {
  readonly payment = input.required<PaymentDto>();
  readonly monetary = input.required<PaymentMonetarySummary>();
  readonly statusBadge = input.required<PaymentHistoryBadge>();
  readonly syncBadge = input<PaymentHistoryBadge | null>(null);
  readonly attentionNotice = input<PaymentAttentionNotice | null>(null);
  readonly methodLabel = input<string | null>(null);
  readonly orderNumber = input<string | null>(null);
  readonly refreshing = input<boolean>(false);
  readonly returnQuery = input<PaymentHistoryQuery | null>(null);

  readonly refreshRequested = output<void>();

  protected readonly backQueryParams = computed(() => {
    const query = this.returnQuery();
    return query ? { page: query.page, size: query.size } : undefined;
  });
}
