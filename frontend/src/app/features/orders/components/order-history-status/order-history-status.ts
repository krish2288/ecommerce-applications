import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Icon } from '../../../../shared/ui/icon/icon';
import {
  OrderHistoryAttentionNotice,
  OrderHistoryStatusBadge,
} from '../../data/order-history.model';

@Component({
  selector: 'app-order-history-status',
  standalone: true,
  imports: [Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-history-status.html',
  styleUrl: './order-history-status.scss',
})
export class OrderHistoryStatus {
  readonly lifecycleBadge = input.required<OrderHistoryStatusBadge>();
  readonly paymentBadge = input.required<OrderHistoryStatusBadge>();
  readonly attentionNotice = input<OrderHistoryAttentionNotice | null>(null);
}
