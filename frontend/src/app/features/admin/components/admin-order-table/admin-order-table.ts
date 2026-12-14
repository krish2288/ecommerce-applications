import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { OrderDto } from '../../../orders/data/order.model';
import {
  describeAdminInventoryStatus,
  describeAdminOrderStatus,
  describeAdminPaymentStatus,
} from '../../data/admin-order.utils';

@Component({
  selector: 'app-admin-order-table',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, Badge, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-order-table.html',
  styleUrl: './admin-order-table.scss',
})
export class AdminOrderTable {
  readonly orders = input.required<readonly OrderDto[]>();
  readonly selectedOrderId = input<number | null>(null);
  readonly unresolvedIds = input<ReadonlySet<number>>(new Set());
  readonly busy = input<boolean>(false);

  readonly inspectRequested = output<OrderDto>();

  protected orderBadge(order: OrderDto) {
    return describeAdminOrderStatus(order);
  }

  protected inventoryBadge(order: OrderDto) {
    return describeAdminInventoryStatus(order);
  }

  protected paymentBadge(order: OrderDto) {
    return describeAdminPaymentStatus(order);
  }

  protected isSelected(orderId: number): boolean {
    return this.selectedOrderId() === orderId;
  }

  protected hasUnresolved(orderId: number): boolean {
    return this.unresolvedIds().has(orderId);
  }
}
