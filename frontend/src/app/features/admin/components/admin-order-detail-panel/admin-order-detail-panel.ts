import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { OrderDto } from '../../../orders/data/order.model';
import { AdminOrderLifecycleAction } from '../../data/admin-order.model';
import { AdminOrderDetailStatus } from '../../data/admin-order.store';
import { UnresolvedOrderMutationRecord } from '../../data/admin-order-mutation-registry.service';
import {
  describeAdminInventoryStatus,
  describeAdminOrderStatus,
  describeAdminPaymentStatus,
  describeAdminReconciliationStatus,
  describeItemReservationStatus,
  evaluateAdminOrderTransitions,
} from '../../data/admin-order.utils';

@Component({
  selector: 'app-admin-order-detail-panel',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, Badge, Button, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-order-detail-panel.html',
  styleUrl: './admin-order-detail-panel.scss',
})
export class AdminOrderDetailPanel {
  readonly order = input<OrderDto | null>(null);
  readonly selectedOrderId = input<number | null>(null);
  readonly detailStatus = input<AdminOrderDetailStatus>('idle');
  readonly detailError = input<string | null>(null);
  readonly unresolvedRecord = input<UnresolvedOrderMutationRecord | null>(null);
  readonly mutating = input<boolean>(false);
  readonly insideDrawer = input<boolean>(false);

  readonly actionRequested = output<{
    readonly order: OrderDto;
    readonly action: AdminOrderLifecycleAction;
  }>();
  readonly verifyRequested = output<number>();
  readonly retryRequested = output<number>();

  protected readonly orderBadge = computed(() => {
    const o = this.order();
    return o ? describeAdminOrderStatus(o) : null;
  });

  protected readonly inventoryBadge = computed(() => {
    const o = this.order();
    return o ? describeAdminInventoryStatus(o) : null;
  });

  protected readonly paymentBadge = computed(() => {
    const o = this.order();
    return o ? describeAdminPaymentStatus(o) : null;
  });

  protected readonly reconciliationBadge = computed(() => {
    const o = this.order();
    return o ? describeAdminReconciliationStatus(o) : null;
  });

  protected readonly transitions = computed(() => {
    const o = this.order();
    if (!o) {
      return null;
    }
    return evaluateAdminOrderTransitions(o, this.unresolvedRecord() !== null);
  });

  protected itemBadge(status: string) {
    return describeItemReservationStatus(status);
  }
}
