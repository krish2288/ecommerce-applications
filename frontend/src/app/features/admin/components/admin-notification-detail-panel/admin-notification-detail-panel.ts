import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { NotificationDto } from '../../../notifications/data/notification.model';
import {
  describeNotificationCategory,
  describeNotificationChannel,
} from '../../../notifications/data/notification.utils';
import {
  AdminNotificationRetryEligibility,
  AdminNotificationSimulatedOutcome,
  MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS,
} from '../../data/admin-notification.model';
import {
  AdminNotificationDetailStatus,
  AdminNotificationRetryFeedback,
} from '../../data/admin-notification.store';
import { describeNotificationDeliveryStatus } from '../../data/admin-notification.utils';

@Component({
  selector: 'app-admin-notification-detail-panel',
  standalone: true,
  imports: [DatePipe, RouterLink, Badge, Button, Icon, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-notification-detail-panel.html',
  styleUrl: './admin-notification-detail-panel.scss',
})
export class AdminNotificationDetailPanel {
  readonly notification = input<NotificationDto | null>(null);
  readonly selectedNotificationId = input<number | null>(null);
  readonly detailStatus = input<AdminNotificationDetailStatus>('idle');
  readonly detailError = input<string | null>(null);
  readonly retryEligibility = input<AdminNotificationRetryEligibility | null>(null);
  readonly retrying = input(false);
  readonly retryFeedback = input<AdminNotificationRetryFeedback | null>(null);
  readonly insideDrawer = input(false);

  readonly retryLoadRequested = output<number>();
  readonly retryDeliveryRequested = output<{
    readonly id: number;
    readonly simulatedOutcome: AdminNotificationSimulatedOutcome;
  }>();
  readonly dismissFeedbackRequested = output<void>();

  protected readonly selectedOutcome = signal<AdminNotificationSimulatedOutcome>('SENT');
  protected readonly maxRetryAttempts = MAX_ADMIN_NOTIFICATION_RETRY_ATTEMPTS;

  protected readonly outcomeOptions: readonly SelectOption<AdminNotificationSimulatedOutcome>[] = [
    { label: 'Simulate Delivery Success (SENT)', value: 'SENT' },
    { label: 'Simulate Provider Failure (FAILED)', value: 'FAILED' },
  ];

  protected readonly categoryMeta = computed(() => {
    const n = this.notification();
    return n ? describeNotificationCategory(n.type) : null;
  });

  protected readonly channelMeta = computed(() => {
    const n = this.notification();
    return n ? describeNotificationChannel(n) : null;
  });

  protected readonly deliveryBadge = computed(() => {
    const n = this.notification();
    return n ? describeNotificationDeliveryStatus(n.deliveryStatus) : null;
  });

  protected readonly matchingFeedback = computed(() => {
    const fb = this.retryFeedback();
    const currentId = this.notification()?.id;
    return fb && currentId !== undefined && fb.notificationId === currentId ? fb : null;
  });

  protected onOutcomeChange(raw: string | null): void {
    this.selectedOutcome.set(raw === 'FAILED' ? 'FAILED' : 'SENT');
  }

  protected onTriggerRetry(id: number): void {
    this.retryDeliveryRequested.emit({
      id,
      simulatedOutcome: this.selectedOutcome(),
    });
  }
}
