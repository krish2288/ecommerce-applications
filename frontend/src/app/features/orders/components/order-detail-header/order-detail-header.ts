import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { OrderHistoryQuery } from '../../data/order-history.model';
import { buildOrderHistoryQueryParams } from '../../data/order-history-query.utils';
import {
  describeOrderLifecycleForHistory,
  describeOrderPaymentForHistory,
  resolveOrderAttentionNotice,
} from '../../data/order-history-status.utils';
import { describeInventoryStatus } from '../../data/order-status.utils';
import { OrderDto } from '../../data/order.model';

@Component({
  selector: 'app-order-detail-header',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-detail-header.html',
  styleUrl: './order-detail-header.scss',
})
export class OrderDetailHeader {
  readonly order = input.required<OrderDto>();
  readonly refreshing = input<boolean>(false);
  readonly returnQuery = input<OrderHistoryQuery | null>(null);
  readonly refreshRequested = output<void>();

  protected readonly backQueryParams = computed(() => {
    const query = this.returnQuery();
    return query ? buildOrderHistoryQueryParams(query) : null;
  });

  protected readonly lifecycleBadge = computed(() =>
    describeOrderLifecycleForHistory(this.order()),
  );

  protected readonly paymentBadge = computed(() =>
    describeOrderPaymentForHistory(this.order()),
  );

  protected readonly inventoryLabel = computed(() =>
    describeInventoryStatus(this.order().inventoryStatus),
  );

  protected readonly attentionNotice = computed(() =>
    resolveOrderAttentionNotice(this.order()),
  );
}
