import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Icon } from '../../../../shared/ui/icon/icon';
import {
  PaymentDetailRefundSyncState,
  PaymentMonetarySummary,
} from '../../data/payment-history.model';
import { describeRefundStatus } from '../../data/payment-ledger.utils';
import { PaymentRefundDto } from '../../data/payment.model';

@Component({
  selector: 'app-payment-refunds-list',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-refunds-list.html',
  styleUrl: './payment-refunds-list.scss',
})
export class PaymentRefundsList {
  readonly refunds = input.required<readonly PaymentRefundDto[]>();
  readonly monetary = input.required<PaymentMonetarySummary>();
  readonly refundSync = input<PaymentDetailRefundSyncState | null>(null);

  protected statusBadge(status: string) {
    return describeRefundStatus(status);
  }
}
