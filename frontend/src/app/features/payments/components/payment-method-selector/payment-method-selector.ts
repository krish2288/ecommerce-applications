import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Icon } from '../../../../shared/ui/icon/icon';
import {
  SUPPORTED_PAYMENT_METHOD_OPTIONS,
} from '../../data/payment-status.utils';
import { SupportedPaymentMethod } from '../../data/payment.model';

@Component({
  selector: 'app-payment-method-selector',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-method-selector.html',
  styleUrl: './payment-method-selector.scss',
})
export class PaymentMethodSelector {
  readonly selectedMethod = input.required<SupportedPaymentMethod>();
  readonly disabled = input<boolean>(false);
  readonly methodSelected = output<SupportedPaymentMethod>();

  protected readonly options = SUPPORTED_PAYMENT_METHOD_OPTIONS;

  protected onSelect(method: SupportedPaymentMethod): void {
    if (!this.disabled()) {
      this.methodSelected.emit(method);
    }
  }
}
