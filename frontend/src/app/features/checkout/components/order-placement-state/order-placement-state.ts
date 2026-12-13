import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import { describeOrderStatus } from '../../../orders/data/order-status.utils';
import {
  FrozenOrderSubmissionAttempt,
  OrderSubmissionState,
  UnresolvedOutcomeMarker,
} from '../../data/order-submission.model';

@Component({
  selector: 'app-order-placement-state',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-placement-state.html',
  styleUrl: './order-placement-state.scss',
})
export class OrderPlacementState {
  readonly state = input.required<OrderSubmissionState>();
  readonly message = input<string | null>(null);
  readonly frozenAttempt = input<FrozenOrderSubmissionAttempt | null>(null);
  readonly expiredMarker = input<UnresolvedOutcomeMarker | null>(null);
  readonly canDiscard = input<boolean>(false);
  readonly isConflict = input<boolean>(false);
  readonly isBusy = input<boolean>(false);
  readonly recentOrders = input<readonly OrderDto[] | null>(null);
  readonly recentOrdersLoading = input<boolean>(false);

  readonly retrySubmission = output<void>();
  readonly lookupRecentOrders = output<void>();
  readonly discardAttempt = output<void>();
  readonly acknowledgeExpiry = output<void>();

  protected orderStatusLabel(order: OrderDto): string {
    return describeOrderStatus(order.orderStatus);
  }
}
