import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { describeTransactionStatus } from '../../data/payment-ledger.utils';
import { PaymentTransactionDto } from '../../data/payment.model';
import { describePaymentMethodLabel } from '../../data/payment-status.utils';

@Component({
  selector: 'app-payment-transactions-list',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-transactions-list.html',
  styleUrl: './payment-transactions-list.scss',
})
export class PaymentTransactionsList {
  readonly transactions = input.required<readonly PaymentTransactionDto[]>();

  protected statusBadge(status: string) {
    return describeTransactionStatus(status);
  }

  protected methodLabel(method: string): string {
    return describePaymentMethodLabel(method);
  }
}
