import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { Icon, IconName } from '../../../../shared/ui/icon/icon';
import { OrderConfirmationEvaluation } from '../../data/order-confirmation.model';
import { OrderDto } from '../../data/order.model';

@Component({
  selector: 'app-confirmation-hero',
  standalone: true,
  imports: [RouterLink, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './confirmation-hero.html',
  styleUrl: './confirmation-hero.scss',
})
export class ConfirmationHero {
  readonly order = input.required<OrderDto>();
  readonly evaluation = input.required<OrderConfirmationEvaluation>();
  readonly paymentReference = input<string | null>(null);
  readonly refreshing = input<boolean>(false);
  readonly pollingActive = input<boolean>(false);
  readonly pollingTimedOut = input<boolean>(false);

  readonly printRequested = output<void>();
  readonly refreshRequested = output<void>();

  protected readonly heroClass = computed(() => `conf-hero--${this.evaluation().tone}`);

  protected readonly statusIcon = computed<IconName>(() => {
    switch (this.evaluation().tone) {
      case 'success':
        return 'check-circle';
      case 'warning':
      case 'error':
        return 'alert';
      default:
        return 'info';
    }
  });

  protected readonly liveRegionMode = computed<'polite' | 'off'>(() =>
    this.pollingActive() ? 'off' : 'polite',
  );
}
