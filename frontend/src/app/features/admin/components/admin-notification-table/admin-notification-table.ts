import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { NotificationDto } from '../../../notifications/data/notification.model';
import {
  describeNotificationCategory,
  describeNotificationChannel,
} from '../../../notifications/data/notification.utils';
import {
  describeNotificationDeliveryStatus,
  evaluateAdminNotificationRetryEligibility,
} from '../../data/admin-notification.utils';

@Component({
  selector: 'app-admin-notification-table',
  standalone: true,
  imports: [DatePipe, RouterLink, Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-notification-table.html',
  styleUrl: './admin-notification-table.scss',
})
export class AdminNotificationTable {
  readonly notifications = input.required<readonly NotificationDto[]>();
  readonly selectedNotificationId = input<number | null>(null);
  readonly busy = input(false);

  readonly inspectRequested = output<NotificationDto>();

  protected isSelected(id: number): boolean {
    return this.selectedNotificationId() === id;
  }

  protected categoryMeta(n: NotificationDto) {
    return describeNotificationCategory(n.type);
  }

  protected channelMeta(n: NotificationDto) {
    return describeNotificationChannel(n);
  }

  protected deliveryBadge(n: NotificationDto) {
    return describeNotificationDeliveryStatus(n.deliveryStatus);
  }

  protected retryInfo(n: NotificationDto) {
    return evaluateAdminNotificationRetryEligibility(n);
  }
}
