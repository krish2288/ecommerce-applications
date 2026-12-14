import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import {
  NotificationDeliveryStatus,
  NotificationDto,
  NotificationType,
} from '../../../notifications/data/notification.model';
import {
  isKnownNotificationDeliveryStatus,
  isKnownNotificationType,
  NOTIFICATION_TYPE_FILTER_OPTIONS,
  parseStrictPositiveNotificationId,
} from '../../../notifications/data/notification.utils';
import { AdminNotificationDetailPanel } from '../../components/admin-notification-detail-panel/admin-notification-detail-panel';
import { AdminNotificationTable } from '../../components/admin-notification-table/admin-notification-table';
import {
  ADMIN_NOTIFICATION_PAGE_SIZE_OPTIONS,
  AdminNotificationQuery,
  AdminNotificationSimulatedOutcome,
} from '../../data/admin-notification.model';
import { AdminNotificationStore } from '../../data/admin-notification.store';
import {
  ADMIN_NOTIFICATION_STATUS_FILTER_OPTIONS,
  createDefaultAdminNotificationQuery,
  parseAdminNotificationQueryParams,
  serializeAdminNotificationQueryParams,
} from '../../data/admin-notification.utils';

@Component({
  selector: 'app-admin-notifications-page',
  standalone: true,
  imports: [
    DatePipe,
    Badge,
    Button,
    Drawer,
    EmptyState,
    ErrorState,
    Icon,
    Pagination,
    Select,
    Skeleton,
    AdminNotificationTable,
    AdminNotificationDetailPanel,
  ],
  providers: [AdminNotificationStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-notifications.html',
  styleUrl: './admin-notifications.scss',
})
export class AdminNotificationsPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly store = inject(AdminNotificationStore);

  private readonly routeQueryParams = toSignal(this.route.queryParams, {
    initialValue: this.route.snapshot.queryParams,
  });

  private readonly routeParams = toSignal(this.route.params, {
    initialValue: this.route.snapshot.params,
  });

  private readonly parsedQuery = computed(() =>
    parseAdminNotificationQueryParams(this.routeQueryParams()),
  );
  protected readonly query = computed(() => this.parsedQuery().query);

  protected readonly draftType = signal<NotificationType | ''>('');
  protected readonly draftDeliveryStatus = signal<NotificationDeliveryStatus | ''>('');
  protected readonly mobileDrawerOpen = signal(false);
  protected readonly isDesktopSplit = signal(this.checkDesktopSplit());

  private lastLoadedKey: string | null = null;
  private lastRouteParam: string | null = null;

  protected readonly typeOptions: readonly SelectOption<string>[] =
    NOTIFICATION_TYPE_FILTER_OPTIONS.map((opt) => ({
      label: opt.label,
      value: opt.value,
    }));

  protected readonly statusOptions: readonly SelectOption<string>[] =
    ADMIN_NOTIFICATION_STATUS_FILTER_OPTIONS.map((opt) => ({
      label: opt.label,
      value: opt.value,
    }));

  protected readonly pageSizeOptions: readonly SelectOption<number>[] =
    ADMIN_NOTIFICATION_PAGE_SIZE_OPTIONS.map((size) => ({
      label: `${size} per page`,
      value: size,
    }));

  protected readonly hasActiveFilter = computed(() => {
    const q = this.query();
    return q.type !== null || q.deliveryStatus !== null;
  });

  protected readonly isDetailRetrying = computed(() => {
    const id = this.store.selectedNotificationId();
    return id !== null && this.store.retryingIds().has(id);
  });

  protected readonly drawerTitle = computed(() => {
    const detail = this.store.detailNotification();
    if (detail) {
      return `Notification #${detail.id}`;
    }
    const id = this.store.selectedNotificationId();
    return id ? `Notification #${id}` : 'Notification Details';
  });

  protected readonly liveAnnouncement = computed(() => {
    const status = this.store.listStatus();
    if (status === 'loading') {
      return 'Loading notification delivery records.';
    }
    if (status === 'error' || status === 'malformed') {
      return this.store.listError() ?? 'Unable to load notifications.';
    }
    if (status === 'loaded') {
      return `Showing ${this.store.notifications().length} of ${this.store.totalElements()} notifications.`;
    }
    return '';
  });

  constructor() {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(min-width: 1180px)');
      const onChange = (event: MediaQueryListEvent) => {
        this.isDesktopSplit.set(event.matches);
        if (event.matches) {
          this.mobileDrawerOpen.set(false);
        }
      };
      mql.addEventListener('change', onChange);
      this.destroyRef.onDestroy(() => mql.removeEventListener('change', onChange));
    }

    effect(() => {
      const parsed = this.parsedQuery();
      const q = parsed.query;
      if (parsed.hadInvalidParams) {
        untracked(() => this.navigateWithQuery(q, true));
        return;
      }

      const key = JSON.stringify(q);
      untracked(() => {
        this.draftType.set(q.type ?? '');
        this.draftDeliveryStatus.set(q.deliveryStatus ?? '');
        if (this.lastLoadedKey !== key) {
          this.lastLoadedKey = key;
          this.store.loadNotifications(q);
        }
      });
    });

    effect(() => {
      const redirectPage = this.store.outOfRangeTargetPage();
      if (redirectPage !== null) {
        const current = this.query();
        if (current.page !== redirectPage) {
          untracked(() => this.navigateWithQuery({ ...current, page: redirectPage }, true));
        }
      }
    });

    effect(() => {
      const rawParam = this.routeParams()['notificationId'] as string | undefined;
      const normalized = rawParam !== undefined ? String(rawParam) : null;
      untracked(() => {
        if (normalized === this.lastRouteParam) {
          return;
        }
        this.lastRouteParam = normalized;
        if (normalized === null) {
          return;
        }
        this.store.inspectNotification(normalized);
        if (!this.isDesktopSplit()) {
          this.mobileDrawerOpen.set(true);
        }
      });
    });
  }

  protected onApplyFilters(): void {
    const rawType = this.draftType();
    const rawStatus = this.draftDeliveryStatus();
    const next: AdminNotificationQuery = {
      ...this.query(),
      page: 0,
      type: rawType && isKnownNotificationType(rawType) ? rawType : null,
      deliveryStatus:
        rawStatus && isKnownNotificationDeliveryStatus(rawStatus) ? rawStatus : null,
    };
    this.navigateWithQuery(next);
  }

  protected onResetFilters(): void {
    const defaults = createDefaultAdminNotificationQuery();
    this.draftType.set('');
    this.draftDeliveryStatus.set('');
    this.navigateWithQuery({ ...defaults, size: this.query().size });
  }

  protected onPageSizeChange(rawSize: number | string | null): void {
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size)) {
      return;
    }
    this.navigateWithQuery({ ...this.query(), page: 0, size });
  }

  protected onPageChange(page: number): void {
    this.navigateWithQuery({ ...this.query(), page });
  }

  protected onRefresh(): void {
    this.store.loadNotifications(this.query(), { refreshSummary: true });
    const selectedId = this.store.selectedNotificationId();
    if (selectedId !== null) {
      this.store.inspectNotification(selectedId);
    }
  }

  protected onInspectNotification(notification: NotificationDto): void {
    this.store.inspectNotification(notification.id);
    if (!this.isDesktopSplit()) {
      this.mobileDrawerOpen.set(true);
    }
  }

  protected onCloseMobileDrawer(): void {
    this.mobileDrawerOpen.set(false);
    if (parseStrictPositiveNotificationId(this.routeParams()['notificationId']) !== null) {
      void this.router.navigate(['/admin/notifications'], {
        queryParams: serializeAdminNotificationQueryParams(this.query()),
      });
    }
  }

  protected onRetryDeliveryRequested(event: {
    readonly id: number;
    readonly simulatedOutcome: AdminNotificationSimulatedOutcome;
  }): void {
    if (this.store.retryingIds().has(event.id)) {
      return;
    }

    this.confirmDialog
      .confirm({
        title: `Retry Notification #${event.id}?`,
        message: `Dispatch another ${event.simulatedOutcome === 'SENT' ? 'simulated success (SENT)' : 'simulated failure (FAILED)'} attempt for this failed notification. Customer inbox unread state will not be modified.`,
        confirmLabel: 'Confirm Retry',
        cancelLabel: 'Cancel',
        variant: event.simulatedOutcome === 'FAILED' ? 'destructive' : 'standard',
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((confirmed: boolean) => {
        if (confirmed) {
          this.store.retryDelivery(event.id, event.simulatedOutcome);
        }
      });
  }

  private navigateWithQuery(query: AdminNotificationQuery, replaceUrl = false): void {
    const baseCommands =
      parseStrictPositiveNotificationId(this.routeParams()['notificationId']) !== null
        ? ['/admin/notifications', Number(this.routeParams()['notificationId'])]
        : ['/admin/notifications'];
    void this.router.navigate(baseCommands, {
      queryParams: serializeAdminNotificationQueryParams(query),
      replaceUrl,
    });
  }

  private checkDesktopSplit(): boolean {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(min-width: 1180px)').matches;
    }
    return true;
  }
}
