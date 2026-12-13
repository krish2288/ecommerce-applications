import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { NotificationDto } from '../../data/notification.model';
import {
  describeNotificationCategory,
  describeNotificationChannel,
  resolveNotificationActions,
} from '../../data/notification.utils';

@Component({
  selector: 'app-notification-card',
  standalone: true,
  imports: [DatePipe, RouterLink, Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './notification-card.html',
  styleUrl: './notification-card.scss',
})
export class NotificationCard {
  readonly notification = input.required<NotificationDto>();
  readonly marking = input<boolean>(false);
  readonly markAllBusy = input<boolean>(false);

  readonly markReadRequested = output<number>();

  protected readonly categoryMeta = computed(() =>
    describeNotificationCategory(this.notification().type),
  );

  protected readonly channelMeta = computed(() =>
    describeNotificationChannel(this.notification()),
  );

  protected readonly actionLinks = computed(() =>
    resolveNotificationActions(this.notification()),
  );

  protected readonly headingId = computed(() => `notif-card-${this.notification().id}`);

  protected onMarkRead(): void {
    this.markReadRequested.emit(this.notification().id);
  }
}
