import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Spinner } from '../../../../shared/ui/spinner/spinner';
import { OrderDto } from '../../../orders/data/order.model';
import { describeInventoryStatus, describeOrderStatus } from '../../../orders/data/order-status.utils';
import { describePaymentMethodLabel } from '../../data/payment-status.utils';
import { FrozenPaymentAttempt, PaymentSubmissionState } from '../../data/payment-submission.model';

@Component({
  selector: 'app-payment-processing-state',
  standalone: true,
  imports: [CurrencyPipe, RouterLink, Button, Icon, Spinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-processing-state.html',
  styleUrl: './payment-processing-state.scss',
})
export class PaymentProcessingState {
  readonly order = input.required<OrderDto>();
  readonly submissionState = input.required<PaymentSubmissionState>();
  readonly statusMessage = input<string | null>(null);
  readonly frozenAttempt = input<FrozenPaymentAttempt | null>(null);
  readonly canResumeAttempt = input<boolean>(false);
  readonly storageUnavailableAfterDispatch = input<boolean>(false);
  readonly pollingActive = input<boolean>(false);
  readonly pollingTimedOut = input<boolean>(false);
  readonly busy = input<boolean>(false);

  readonly refreshStatus = output<void>();
  readonly resumeAttempt = output<void>();

  protected readonly methodLabel = computed(() =>
    describePaymentMethodLabel(this.frozenAttempt()?.method),
  );

  protected readonly orderStatusText = computed(() =>
    describeOrderStatus(this.order().orderStatus),
  );

  protected readonly inventoryStatusText = computed(() =>
    describeInventoryStatus(this.order().inventoryStatus),
  );

  protected readonly headline = computed(() => {
    switch (this.submissionState()) {
      case 'validating':
        return 'Verifying Authoritative Order Readiness';
      case 'submitting':
        return 'Processing Simulated Payment';
      case 'outcome-unconfirmed':
        return 'Payment Outcome Unconfirmed';
      case 'existing-in-progress':
        return 'Payment Authorization In Progress';
      case 'synchronization-pending':
        return 'Payment Completed — Synchronizing Order';
      case 'outcome-unknown':
        return 'Previous Payment Outcome Unconfirmed';
      case 'reconciliation-required':
        return 'Inventory Reconciliation Required';
      case 'session-ended':
        return 'Session Ended During Payment';
      default:
        return 'Payment Status Check';
    }
  });

  protected readonly isInFlightSpinner = computed(() => {
    const s = this.submissionState();
    return s === 'validating' || s === 'submitting';
  });

  protected readonly toneClass = computed(() => {
    const s = this.submissionState();
    if (s === 'synchronization-pending') {
      return 'pay-proc--success';
    }
    if (s === 'session-ended' || s === 'blocked') {
      return 'pay-proc--error';
    }
    return 'pay-proc--warning';
  });
}
