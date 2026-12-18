import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { formatCurrencyAmount } from '../../../../core/utils/monetary.utils';
import { BrandLogo } from '../../../../shared/branding/brand-logo/brand-logo';
import { Button } from '../../../../shared/ui/button/button';
import { PaymentDto } from '../../../payments/data/payment.model';
import {
  describePaymentGatewayStatus,
  describePaymentMethodLabel,
} from '../../../payments/data/payment-status.utils';
import { OrderConfirmationEvaluation } from '../../data/order-confirmation.model';
import { OrderDto } from '../../data/order.model';

@Component({
  selector: 'app-payment-receipt',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, BrandLogo, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-receipt.html',
  styleUrl: './payment-receipt.scss',
})
export class PaymentReceipt {
  readonly order = input.required<OrderDto>();
  readonly payment = input.required<PaymentDto>();
  readonly evaluation = input.required<OrderConfirmationEvaluation>();

  readonly printRequested = output<void>();

  protected readonly methodLabel = computed(() =>
    describePaymentMethodLabel(this.payment().paymentMethod),
  );

  protected readonly statusLabel = computed(() =>
    describePaymentGatewayStatus(this.payment().status),
  );

  protected readonly transactionTimestamp = computed(
    () => this.payment().transactionDate ?? null,
  );

  protected readonly paymentCreatedTimestamp = computed(
    () => (!this.payment().transactionDate ? (this.payment().createdAt ?? null) : null),
  );

  protected readonly hasRefundActivity = computed(() => {
    const p = this.payment();
    return (p.refundedAmount ?? 0) > 0 || (p.refunds?.length ?? 0) > 0;
  });

  protected readonly verifiedRefundedAmount = computed(
    () => this.evaluation().monetary.refundedAmount,
  );

  protected readonly netSettledAmount = computed(() => {
    const m = this.evaluation().monetary;
    const paid = m.recordedPaymentAmount ?? this.payment().amount;
    return Math.max(0, Math.round((paid - m.refundedAmount) * 100) / 100);
  });

  protected readonly receiptStatusBanner = computed(() => {
    switch (this.evaluation().kind) {
      case 'sync-pending':
        return 'Order Synchronization Pending — Payment is recorded, while final order and stock confirmation are completing.';
      case 'historical-completed':
        return 'Historical Transaction Record — Paid order migrated from earlier ledger metadata.';
      case 'refund-related': {
        const evalState = this.evaluation();
        if (!evalState.printPermitted) {
          return `Refund-Adjusted Transaction Record (Printing Disabled) — ${evalState.blockingReason ?? 'Refund ledger verification required.'}`;
        }
        return this.payment().status === 'REFUNDED'
          ? `Fully Refunded Transaction Record — Not an Active Paid Receipt (${formatCurrencyAmount(0, evalState.monetary.currency)} Net Settled).`
          : `Refund-Adjusted Transaction Record — Payment status: ${this.statusLabel()}.`;
      }
      default:
        return null;
    }
  });
}
