import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Icon, IconName } from '../../../../shared/ui/icon/icon';
import {
  OrderLifecycleEvaluation,
  OrderLifecycleStepStatus,
} from '../../data/order-detail.model';

@Component({
  selector: 'app-order-lifecycle-timeline',
  standalone: true,
  imports: [DatePipe, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-lifecycle-timeline.html',
  styleUrl: './order-lifecycle-timeline.scss',
})
export class OrderLifecycleTimeline {
  readonly evaluation = input.required<OrderLifecycleEvaluation>();

  protected stepIcon(status: OrderLifecycleStepStatus): IconName {
    switch (status) {
      case 'completed':
        return 'check-circle';
      case 'current':
        return 'info';
      case 'failed':
      case 'unverified':
        return 'alert';
      case 'cancelled':
        return 'close';
      default:
        return 'chevron-right';
    }
  }

  protected stepStateLabel(status: OrderLifecycleStepStatus): string {
    switch (status) {
      case 'completed':
        return 'Completed';
      case 'current':
        return 'Current stage';
      case 'upcoming':
        return 'Upcoming';
      case 'cancelled':
        return 'Not reached (cancelled)';
      case 'failed':
        return 'Not reached (failed)';
      case 'unverified':
        return 'Unverified';
    }
  }
}
