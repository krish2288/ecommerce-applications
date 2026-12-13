import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import { CombinedPaymentGateState } from '../../data/payment-status.utils';

@Component({
  selector: 'app-payment-eligibility-state',
  standalone: true,
  imports: [RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-eligibility-state.html',
  styleUrl: './payment-eligibility-state.scss',
})
export class PaymentEligibilityState {
  readonly order = input.required<OrderDto>();
  readonly gateState = input.required<CombinedPaymentGateState>();
  readonly refreshing = input<boolean>(false);

  readonly refreshStatus = output<void>();

  protected readonly bannerClass = computed(() => {
    const kind = this.gateState().kind;
    return kind === 'requires-order-review' ||
      kind === 'lookup-unavailable' ||
      kind === 'existing-in-progress' ||
      kind === 'existing-unknown'
      ? 'pay-elig--warning'
      : 'pay-elig--error';
  });
}
