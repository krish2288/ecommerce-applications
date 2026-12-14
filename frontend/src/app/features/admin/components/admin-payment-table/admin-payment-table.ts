import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { PaymentHistoryBadge, PaymentDetailRefundSyncState } from '../../../payments/data/payment-history.model';
import {
  describePaymentLedgerStatus,
  describePaymentSyncStatus,
  resolvePaymentTimestampInfo,
} from '../../../payments/data/payment-ledger.utils';
import { PaymentDto } from '../../../payments/data/payment.model';
import { describePaymentMethodLabel } from '../../../payments/data/payment-status.utils';
import { AdminPaymentMonetaryView } from '../../data/admin-payment.model';
import { buildAdminPaymentMonetarySummary } from '../../data/admin-payment.utils';

@Component({
  selector: 'app-admin-payment-table',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, Badge, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-payment-table.html',
  styleUrl: './admin-payment-table.scss',
})
export class AdminPaymentTable {
  readonly payments = input.required<readonly PaymentDto[]>();
  readonly selectedPaymentId = input<number | null>(null);
  readonly busy = input(false);
  readonly inspectedPayment = input<PaymentDto | null>(null);
  readonly inspectedRefundSync = input<PaymentDetailRefundSyncState | null>(null);

  readonly inspectRequested = output<PaymentDto>();

  protected isSelected(paymentId: number): boolean {
    return this.selectedPaymentId() === paymentId;
  }

  protected monetaryView(payment: PaymentDto): AdminPaymentMonetaryView {
    const inspected = this.inspectedPayment();
    const sync = this.inspectedRefundSync();
    if (inspected && inspected.id === payment.id && sync !== null) {
      return buildAdminPaymentMonetarySummary(inspected, sync);
    }
    return buildAdminPaymentMonetarySummary(payment, null);
  }

  protected statusBadge(payment: PaymentDto): PaymentHistoryBadge {
    return describePaymentLedgerStatus(payment);
  }

  protected syncBadge(payment: PaymentDto): PaymentHistoryBadge | null {
    return describePaymentSyncStatus(payment);
  }

  protected methodLabel(payment: PaymentDto): string {
    return describePaymentMethodLabel(payment.paymentMethod);
  }

  protected timestampInfo(payment: PaymentDto) {
    return resolvePaymentTimestampInfo(payment);
  }

  protected operationalFlag(payment: PaymentDto): {
    readonly variant: 'err' | 'warn';
    readonly text: string;
  } | null {
    if (payment.status === 'UNKNOWN') {
      return { variant: 'warn', text: 'Gateway outcome unconfirmed' };
    }
    if (payment.status === 'REFUND_FAILED') {
      return { variant: 'err', text: 'Refund attempt failed' };
    }
    if (payment.eventDispatchStatus === 'FAILED') {
      return { variant: 'err', text: 'Event dispatch failed' };
    }
    if (payment.eventDispatchStatus === 'PENDING') {
      return { variant: 'warn', text: 'Event dispatch pending' };
    }
    return null;
  }
}
