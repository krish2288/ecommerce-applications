import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import {
  describeInventoryStatus,
  describeOrderStatus,
  describePaymentStatus,
} from '../../../orders/data/order-status.utils';
import {
  CombinedPaymentGateState,
  describeEventDispatchStatus,
  describePaymentGatewayStatus,
  isPaymentAndOrderFullySynchronized,
} from '../../data/payment-status.utils';
import { PaymentDto } from '../../data/payment.model';

@Component({
  selector: 'app-payment-existing-state',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-existing-state.html',
  styleUrl: './payment-existing-state.scss',
})
export class PaymentExistingState {
  readonly payment = input.required<PaymentDto>();
  readonly order = input.required<OrderDto>();
  readonly gateState = input.required<CombinedPaymentGateState>();
  readonly refreshing = input<boolean>(false);
  readonly pollingActive = input<boolean>(false);
  readonly pollingTimedOut = input<boolean>(false);

  readonly refreshStatus = output<void>();

  protected readonly toneClass = computed(() => {
    const k = this.gateState().kind;
    if (k === 'existing-completed') {
      return 'pay-existing--success';
    }
    if (
      k === 'existing-unknown' ||
      k === 'existing-in-progress' ||
      k === 'existing-refund' ||
      k === 'existing-reconciliation-required' ||
      k === 'existing-abandoned'
    ) {
      return 'pay-existing--warning';
    }
    return 'pay-existing--error';
  });

  protected readonly isFullySynchronized = computed(() =>
    isPaymentAndOrderFullySynchronized(this.order(), this.payment()),
  );

  protected readonly gatewayStatusText = computed(() =>
    describePaymentGatewayStatus(this.payment().status),
  );

  protected readonly eventStatusText = computed(() =>
    describeEventDispatchStatus(this.payment().eventDispatchStatus),
  );

  protected readonly orderStatusText = computed(() =>
    describeOrderStatus(this.order().orderStatus),
  );

  protected readonly orderPaymentText = computed(() =>
    describePaymentStatus(this.order().paymentStatus),
  );

  protected readonly inventoryStatusText = computed(() =>
    describeInventoryStatus(this.order().inventoryStatus),
  );
}
