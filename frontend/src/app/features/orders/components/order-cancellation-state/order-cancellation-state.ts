import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import {
  OrderCancellationEligibility,
  OrderCancellationState,
} from '../../data/order-detail.model';
import { describeInventoryStatus } from '../../data/order-status.utils';
import { OrderDto } from '../../data/order.model';

@Component({
  selector: 'app-order-cancellation-state',
  standalone: true,
  imports: [Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-cancellation-state.html',
  styleUrl: './order-cancellation-state.scss',
})
export class OrderCancellationStateCard {
  readonly order = input.required<OrderDto>();
  readonly cancellationState = input.required<OrderCancellationState>();
  readonly cancellationMessage = input<string | null>(null);
  readonly eligibility = input.required<OrderCancellationEligibility>();
  readonly releasePollingActive = input<boolean>(false);
  readonly releasePollingTimedOut = input<boolean>(false);
  readonly refreshing = input<boolean>(false);

  readonly cancelRequested = output<void>();
  readonly refreshRequested = output<void>();

  protected readonly isBusy = computed(() => {
    const s = this.cancellationState();
    return s === 'confirming' || s === 'validating' || s === 'cancelling';
  });

  protected readonly inventoryLabel = computed(() =>
    describeInventoryStatus(this.order().inventoryStatus),
  );

  protected readonly isCancelledOrder = computed(
    () => this.order().orderStatus === 'CANCELLED',
  );
}
