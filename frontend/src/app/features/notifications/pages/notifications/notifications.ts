import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { NotificationCard } from '../../components/notification-card/notification-card';
import { NotificationCenterStore } from '../../data/notification-center.store';
import { NotificationType } from '../../data/notification.model';
import {
  buildNotificationQueryParams,
  NOTIFICATION_PAGE_SIZES,
  parseNotificationPageQuery,
} from '../../data/notification-query.utils';
import {
  isKnownNotificationType,
  NOTIFICATION_TYPE_FILTER_OPTIONS,
} from '../../data/notification.utils';

@Component({
  selector: 'app-notifications-page',
  standalone: true,
  imports: [
    RouterLink,
    Button,
    EmptyState,
    ErrorState,
    Pagination,
    Skeleton,
    NotificationCard,
  ],
  providers: [NotificationCenterStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './notifications.html',
  styleUrl: './notifications.scss',
})
export class NotificationsPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly store = inject(NotificationCenterStore);

  protected readonly typeOptions = NOTIFICATION_TYPE_FILTER_OPTIONS;
  protected readonly pageSizes = NOTIFICATION_PAGE_SIZES;

  protected readonly hasActiveFilters = computed(() => {
    const q = this.store.query();
    return q.type !== null || q.unreadOnly;
  });

  protected readonly summaryLabel = computed(() => {
    const total = this.store.totalElements();
    const filtered = this.hasActiveFilters();
    const unread = this.store.unreadCount();
    const unreadState = this.store.unreadCountState();

    const totalText = filtered
      ? total === 1
        ? '1 matching notification'
        : `${total} matching notifications`
      : total === 1
        ? '1 notification'
        : `${total} notifications`;

    if (unreadState === 'authoritative' && unread !== null) {
      if (filtered) {
        return unread > 0
          ? `${totalText} · ${unread} unread account-wide`
          : `${totalText} · all account notifications read`;
      }
      return unread > 0 ? `${totalText} · ${unread} unread` : `${totalText} · all read`;
    }

    if (unreadState === 'stale') {
      return filtered
        ? `${totalText} · account unread count may be out of date`
        : `${totalText} · unread count may be out of date`;
    }

    if (unreadState === 'unavailable') {
      return filtered
        ? `${totalText} · account unread count unavailable`
        : `${totalText} · unread count unavailable`;
    }

    return `${totalText} (checking unread count)`;
  });

  constructor() {
    this.route.queryParams.pipe(takeUntilDestroyed()).subscribe((rawParams) => {
      const normalized = parseNotificationPageQuery(rawParams);
      const canonical = buildNotificationQueryParams(normalized);
      const needsCanonicalReplace =
        String(rawParams['page'] ?? '') !== String(canonical['page']) ||
        String(rawParams['size'] ?? '') !== String(canonical['size']) ||
        String(rawParams['type'] ?? '') !== String(canonical['type'] ?? '') ||
        String(rawParams['unreadOnly'] ?? '') !== String(canonical['unreadOnly'] ?? '');

      if (needsCanonicalReplace) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: canonical,
          replaceUrl: true,
        });
        return;
      }

      this.store.loadNotifications(normalized);
    });

    effect(() => {
      const recovered = this.store.recoveredQuery();
      untracked(() => {
        if (recovered) {
          void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: buildNotificationQueryParams(recovered),
            replaceUrl: true,
          });
        }
      });
    });
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected onMarkAllAsRead(): void {
    this.store.markAllAsRead();
  }

  protected onMarkOneAsRead(notificationId: number): void {
    this.store.markAsRead(notificationId);
  }

  protected onTypeFilterChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    const raw = select?.value ?? '';
    const nextType: NotificationType | null = isKnownNotificationType(raw) ? raw : null;
    const current = this.store.query();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: buildNotificationQueryParams({
        ...current,
        page: 0,
        type: nextType,
      }),
    });
  }

  protected onToggleUnreadOnly(): void {
    const current = this.store.query();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: buildNotificationQueryParams({
        ...current,
        page: 0,
        unreadOnly: !current.unreadOnly,
      }),
    });
  }

  protected onPageSizeChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    const parsed = Number(select?.value ?? '');
    if (!Number.isSafeInteger(parsed)) {
      return;
    }
    const current = this.store.query();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: buildNotificationQueryParams({
        ...current,
        page: 0,
        size: parsed,
      }),
    });
  }

  protected onPageChange(nextPage: number): void {
    const current = this.store.query();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: buildNotificationQueryParams({
        ...current,
        page: Math.max(0, Math.trunc(nextPage)),
      }),
    });
  }

  protected onClearFilters(): void {
    const current = this.store.query();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: buildNotificationQueryParams({
        ...current,
        page: 0,
        type: null,
        unreadOnly: false,
      }),
    });
  }

  protected onBrowseCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }

  protected isMarkingId(id: number): boolean {
    return this.store.pendingReadIds().has(id);
  }
}
