import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import {
  describeAdminInventoryStatus,
  describeAdminOrderStatus,
} from '../../data/admin-order.utils';
import {
  PaymentDetailRefundSyncState,
  PaymentHistoryBadge,
  PaymentMonetarySummary,
} from '../../../payments/data/payment-history.model';
import {
  describeRefundStatus,
  describeTransactionStatus,
} from '../../../payments/data/payment-ledger.utils';
import { PaymentDto, PaymentRefundDto } from '../../../payments/data/payment.model';
import {
  AdminPaymentAttentionItem,
  AdminPaymentMonetaryView,
  AdminPaymentOrderVerification,
  AdminRefundEligibility,
  AdminRefundMutationNotice,
  AdminRefundTotalsBreakdown,
  AdminTransactionLedgerVerification,
} from '../../data/admin-payment.model';
import { AdminPaymentDetailStatus } from '../../data/admin-payment.store';
import { UnresolvedRefundMutationRecord } from '../../data/admin-refund-mutation-registry.service';

@Component({
  selector: 'app-admin-payment-detail-panel',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Badge, Button, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-payment-detail-panel.html',
  styleUrl: './admin-payment-detail-panel.scss',
})
export class AdminPaymentDetailPanel {
  readonly payment = input<PaymentDto | null>(null);
  readonly selectedPaymentId = input<number | null>(null);
  readonly detailStatus = input<AdminPaymentDetailStatus>('idle');
  readonly detailError = input<string | null>(null);
  readonly insideDrawer = input(false);

  readonly statusBadge = input<PaymentHistoryBadge | null>(null);
  readonly syncBadge = input<PaymentHistoryBadge | null>(null);
  readonly methodLabel = input<string | null>(null);
  readonly monetary = input<PaymentMonetarySummary | null>(null);
  readonly monetarySummary = input<AdminPaymentMonetaryView | null>(null);
  readonly txVerification = input<AdminTransactionLedgerVerification | null>(null);
  readonly timestampInfo = input<{ readonly timestamp: string | null; readonly label: string }>({
    timestamp: null,
    label: 'Transaction date',
  });
  readonly refundSync = input<PaymentDetailRefundSyncState | null>(null);
  readonly refunds = input<readonly PaymentRefundDto[]>([]);
  readonly refundBreakdown = input<AdminRefundTotalsBreakdown | null>(null);
  readonly orderVerification = input<AdminPaymentOrderVerification | null>(null);
  readonly attentionItems = input<readonly AdminPaymentAttentionItem[]>([]);
  readonly mutating = input(false);
  readonly refundNotice = input<AdminRefundMutationNotice | null>(null);
  readonly refundEligibility = input<AdminRefundEligibility | null>(null);
  readonly unresolvedRefund = input<UnresolvedRefundMutationRecord | null>(null);
  readonly registryCorrupted = input(false);

  readonly retryPaymentRequested = output<number>();
  readonly retryOrderVerificationRequested = output<void>();
  readonly partialRefundRequested = output<PaymentDto>();
  readonly fullRefundRequested = output<PaymentDto>();
  readonly verifyUnresolvedRefundRequested = output<number>();
  readonly dismissUnresolvedRefundRequested = output<number>();
  readonly acknowledgeCorruptedStorageRequested = output<void>();
  readonly dismissRefundNoticeRequested = output<void>();

  protected readonly orderLifecycleBadge = computed(() => {
    const ord = this.orderVerification()?.order;
    return ord ? describeAdminOrderStatus(ord) : null;
  });

  protected readonly orderInventoryBadge = computed(() => {
    const ord = this.orderVerification()?.order;
    return ord ? describeAdminInventoryStatus(ord) : null;
  });

  protected readonly txVerificationBadge = computed<PaymentHistoryBadge>(() => {
    const tx = this.txVerification();
    if (!tx || tx.status === 'empty') {
      return { label: 'No attempts recorded', variant: 'neutral' };
    }
    return tx.status === 'verified'
      ? { label: 'Tx entries valid', variant: 'success' }
      : { label: 'Invalid or duplicate entry', variant: 'error' };
  });

  protected readonly refundSyncBadge = computed<PaymentHistoryBadge>(() => {
    const sync = this.refundSync();
    if (!sync) {
      return { label: 'Not verified', variant: 'neutral' };
    }
    switch (sync.status) {
      case 'verified':
        return sync.refundAmountsVerified
          ? { label: 'Refund ledger verified', variant: 'success' }
          : { label: 'Pending / failed disclosed', variant: 'warning' };
      case 'embedded':
        return { label: 'No refund activity', variant: 'neutral' };
      case 'unavailable':
        return { label: 'Ledger unavailable', variant: 'warning' };
      case 'contradictory':
        return { label: 'Totals contradictory', variant: 'error' };
    }
  });

  protected txStatusBadge(status: string): PaymentHistoryBadge {
    return describeTransactionStatus(status);
  }

  protected rfndStatusBadge(status: string): PaymentHistoryBadge {
    return describeRefundStatus(status);
  }
}
