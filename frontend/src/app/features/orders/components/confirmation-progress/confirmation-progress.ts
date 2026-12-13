import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  CheckoutProgress,
  CheckoutStepState,
} from '../../../checkout/components/checkout-progress/checkout-progress';
import { ConfirmationClassificationKind } from '../../data/order-confirmation.model';

@Component({
  selector: 'app-confirmation-progress',
  standalone: true,
  imports: [CheckoutProgress],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="conf-progress">
      <app-checkout-progress
        [activeStep]="4"
        [markFinalComplete]="markComplete()"
        [paymentStepStatus]="paymentStepStatus()"
        [confirmationStepStatus]="confirmationStepStatus()"
      />
    </div>
  `,
  styles: [
    `
      .conf-progress {
        display: inline-flex;
        align-items: center;
      }

      @media print {
        .conf-progress {
          display: none !important;
        }
      }
    `,
  ],
})
export class ConfirmationProgress {
  readonly markComplete = input<boolean>(false);
  readonly classificationKind = input<ConfirmationClassificationKind | null>(null);
  readonly hasRecordedPayment = input<boolean>(false);

  protected readonly paymentStepStatus = computed<CheckoutStepState>(() => {
    const kind = this.classificationKind();
    switch (kind) {
      case 'confirmed':
      case 'historical-completed':
      case 'sync-pending':
      case 'refund-related':
        return 'done';
      case 'failed':
        return 'failed';
      case 'unknown-or-processing':
      case 'payment-unavailable':
      case 'reconciliation-required':
        return this.hasRecordedPayment() && kind === 'reconciliation-required'
          ? 'done'
          : 'warning';
      case 'unpaid':
      case 'cancelled':
        return 'warning';
      default:
        return this.markComplete() ? 'done' : 'warning';
    }
  });

  protected readonly confirmationStepStatus = computed<CheckoutStepState>(() => {
    const kind = this.classificationKind();
    switch (kind) {
      case 'confirmed':
        return 'done';
      case 'historical-completed':
        return this.markComplete() ? 'done' : 'warning';
      case 'sync-pending':
        return 'current';
      case 'reconciliation-required':
      case 'refund-related':
        return 'warning';
      case 'failed':
      case 'unknown-or-processing':
      case 'cancelled':
      case 'payment-unavailable':
      case 'unpaid':
        return 'default';
      default:
        return this.markComplete() ? 'done' : 'current';
    }
  });
}
