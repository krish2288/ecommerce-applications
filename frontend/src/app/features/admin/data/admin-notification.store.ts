import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, forkJoin, map, Observable, of, Subject, takeUntil } from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationApiService } from '../../notifications/data/notification-api.service';
import { NotificationDto } from '../../notifications/data/notification.model';
import { parseStrictPositiveNotificationId } from '../../notifications/data/notification.utils';
import {
  AdminNotificationQuery,
  AdminNotificationRetryEligibility,
  AdminNotificationSimulatedOutcome,
  AdminNotificationSummaryCounts,
  DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE,
} from './admin-notification.model';
import {
  evaluateAdminNotificationRetryEligibility,
  isValidAdminNotification,
  validateAdminNotificationPage,
} from './admin-notification.utils';

export type AdminNotificationListStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'malformed'
  | 'unauthorized';

export type AdminNotificationDetailStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'not-found'
  | 'invalid-id'
  | 'forbidden'
  | 'error'
  | 'malformed';

export interface AdminNotificationRetryFeedback {
  readonly notificationId: number;
  readonly kind: 'success' | 'error' | 'ambiguous';
  readonly message: string;
  readonly errorCode?: string;
}

@Injectable()
export class AdminNotificationStore {
  private readonly notificationApi = inject(NotificationApiService);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelRequests$ = new Subject<void>();
  private listRequestSeq = 0;
  private summaryRequestSeq = 0;
  private detailRequestSeq = 0;
  private authContextEpoch = 0;
  private lastAuthIdentityKey: string | null = null;
  private lastFilterKey: string | null = null;
  private lastSummaryEpoch: number | null = null;

  readonly listStatus = signal<AdminNotificationListStatus>('idle');
  readonly listError = signal<string | null>(null);
  readonly isStale = signal(false);
  readonly lastSyncAt = signal<Date | null>(null);
  readonly notifications = signal<readonly NotificationDto[]>([]);
  readonly totalElements = signal(0);
  readonly totalPages = signal(0);
  readonly pageNumber = signal(0);
  readonly pageSize = signal(DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE);
  readonly outOfRangeTargetPage = signal<number | null>(null);

  readonly summaryCounts = signal<AdminNotificationSummaryCounts>({
    totalNotifications: null,
    failedDeliveries: null,
    status: 'idle',
    error: null,
  });

  readonly selectedNotificationId = signal<number | null>(null);
  readonly detailStatus = signal<AdminNotificationDetailStatus>('idle');
  readonly detailError = signal<string | null>(null);
  readonly detailNotification = signal<NotificationDto | null>(null);

  readonly retryingIds = signal<ReadonlySet<number>>(new Set());
  readonly retryFeedback = signal<AdminNotificationRetryFeedback | null>(null);

  readonly isLoading = computed(() => this.listStatus() === 'loading');
  readonly isMutating = computed(() => this.retryingIds().size > 0);
  readonly detailRetryEligibility = computed<AdminNotificationRetryEligibility | null>(() => {
    const detail = this.detailNotification();
    return detail ? evaluateAdminNotificationRetryEligibility(detail) : null;
  });

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const admin = this.authStore.isAdmin();
      const userId = this.authStore.user()?.userId ?? null;
      const epoch = this.authStore.sessionEpoch();
      const identityKey =
        authenticated && admin && userId !== null ? `${userId}:${epoch}` : null;

      untracked(() => {
        if (identityKey === null) {
          if (this.lastAuthIdentityKey !== null) {
            this.clearAllState();
          }
          this.lastAuthIdentityKey = null;
          return;
        }
        if (this.lastAuthIdentityKey !== null && this.lastAuthIdentityKey !== identityKey) {
          this.clearAllState();
        }
        this.lastAuthIdentityKey = identityKey;
      });
    });

    this.destroyRef.onDestroy(() => {
      this.cancelRequests$.next();
      this.cancelRequests$.complete();
    });
  }

  clearAllState(): void {
    this.authContextEpoch += 1;
    this.listRequestSeq += 1;
    this.summaryRequestSeq += 1;
    this.detailRequestSeq += 1;
    this.lastFilterKey = null;
    this.lastSummaryEpoch = null;
    this.cancelRequests$.next();

    this.listStatus.set('idle');
    this.listError.set(null);
    this.isStale.set(false);
    this.lastSyncAt.set(null);
    this.notifications.set([]);
    this.totalElements.set(0);
    this.totalPages.set(0);
    this.pageNumber.set(0);
    this.pageSize.set(DEFAULT_ADMIN_NOTIFICATION_PAGE_SIZE);
    this.outOfRangeTargetPage.set(null);
    this.summaryCounts.set({
      totalNotifications: null,
      failedDeliveries: null,
      status: 'idle',
      error: null,
    });
    this.selectedNotificationId.set(null);
    this.detailStatus.set('idle');
    this.detailError.set(null);
    this.detailNotification.set(null);
    this.retryingIds.set(new Set());
    this.retryFeedback.set(null);
  }

  loadNotifications(
    query: AdminNotificationQuery,
    options?: { readonly refreshSummary?: boolean },
  ): void {
    if (!this.hasAdminSession()) {
      this.clearAllState();
      this.listStatus.set('unauthorized');
      this.listError.set('Administrator authentication is required to view notification operations.');
      return;
    }

    this.outOfRangeTargetPage.set(null);

    const requestSeq = ++this.listRequestSeq;
    const epochAtStart = this.authContextEpoch;
    const hadLoadedRows = this.notifications().length > 0;
    const filterKey = `${query.type ?? ''}:${query.deliveryStatus ?? ''}`;
    const currentSummary = this.summaryCounts();
    const canReuseLoadedSummary =
      !options?.refreshSummary &&
      this.lastFilterKey === filterKey &&
      this.lastSummaryEpoch === epochAtStart &&
      currentSummary.status === 'loaded' &&
      currentSummary.totalNotifications !== null &&
      currentSummary.failedDeliveries !== null;

    if (!canReuseLoadedSummary) {
      this.summaryRequestSeq += 1;
    }
    const summarySeqAtStart = this.summaryRequestSeq;

    if (!hadLoadedRows) {
      this.listStatus.set('loading');
    }
    this.listError.set(null);

    const main$ = this.notificationApi.getAdminNotifications({
      page: query.page,
      size: query.size,
      type: query.type,
      deliveryStatus: query.deliveryStatus,
    });

    const isUnfiltered = query.type === null && query.deliveryStatus === null;
    const isFailedOnlyUnTyped = query.type === null && query.deliveryStatus === 'FAILED';

    const totalCount$: Observable<number | null> =
      canReuseLoadedSummary || isUnfiltered
        ? of(null)
        : this.fetchAuthoritativeCount({ page: 0, size: 1 });
    const failedCount$: Observable<number | null> =
      canReuseLoadedSummary || isFailedOnlyUnTyped
        ? of(null)
        : this.fetchAuthoritativeCount({ page: 0, size: 1, deliveryStatus: 'FAILED' });

    if (!canReuseLoadedSummary && this.summaryCounts().status === 'idle') {
      this.summaryCounts.update((s) => ({ ...s, status: 'loading', error: null }));
    }

    forkJoin({
      main: main$,
      totalCount: totalCount$,
      failedCount: failedCount$,
    })
      .pipe(takeUntil(this.cancelRequests$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ main, totalCount, failedCount }) => {
          if (requestSeq !== this.listRequestSeq || epochAtStart !== this.authContextEpoch) {
            return;
          }
          const validated = validateAdminNotificationPage(main);
          if (!validated) {
            this.handleListFailure('Malformed notification page payload received from server.', 'malformed', hadLoadedRows);
            return;
          }

          if (
            validated.content.length === 0 &&
            validated.totalElements > 0 &&
            validated.totalPages > 0 &&
            query.page >= validated.totalPages
          ) {
            this.outOfRangeTargetPage.set(Math.max(0, validated.totalPages - 1));
          }

          this.notifications.set(validated.content);
          this.totalElements.set(validated.totalElements);
          this.totalPages.set(validated.totalPages);
          this.pageNumber.set(validated.number);
          this.pageSize.set(validated.size);
          this.listStatus.set('loaded');
          this.listError.set(null);
          this.isStale.set(false);
          this.lastSyncAt.set(new Date());
          this.lastFilterKey = filterKey;

          if (summarySeqAtStart === this.summaryRequestSeq) {
            const resolvedTotal = isUnfiltered ? validated.totalElements : totalCount;
            const resolvedFailed = isFailedOnlyUnTyped ? validated.totalElements : failedCount;
            if (!canReuseLoadedSummary) {
              this.lastSummaryEpoch = epochAtStart;
              this.updateSummaryFromResponses(resolvedTotal, resolvedFailed);
            } else if (resolvedTotal !== null || resolvedFailed !== null) {
              this.updateSummaryFromResponses(resolvedTotal, resolvedFailed);
            }
          }

          const selectedId = this.selectedNotificationId();
          if (selectedId !== null) {
            const refreshed = validated.content.find((item) => item.id === selectedId);
            if (refreshed) {
              this.detailNotification.set(refreshed);
              this.detailStatus.set('loaded');
              this.detailError.set(null);
            }
          }
        },
        error: (err: unknown) => {
          if (requestSeq !== this.listRequestSeq || epochAtStart !== this.authContextEpoch) {
            return;
          }
          const apiErr = err instanceof ApiError ? err : null;
          if (apiErr?.status === 401 || apiErr?.status === 403) {
            this.clearAllState();
            this.listStatus.set('unauthorized');
            this.listError.set(apiErr.message || 'Administrator authorization is required.');
            return;
          }
          this.handleListFailure(
            apiErr?.message || 'Notification delivery logs are temporarily unavailable.',
            'error',
            hadLoadedRows,
          );
        },
      });
  }

  inspectNotification(rawId: unknown): void {
    const safeId = parseStrictPositiveNotificationId(rawId);
    if (safeId === null) {
      this.selectedNotificationId.set(null);
      this.detailNotification.set(null);
      this.detailStatus.set('invalid-id');
      this.detailError.set('Notification identifier must be a positive whole number.');
      return;
    }

    if (!this.hasAdminSession()) {
      this.clearAllState();
      this.detailStatus.set('forbidden');
      this.detailError.set('Administrator authentication is required.');
      return;
    }

    const requestSeq = ++this.detailRequestSeq;
    const epochAtStart = this.authContextEpoch;

    this.selectedNotificationId.set(safeId);
    this.retryFeedback.set(null);
    const listMatch = this.notifications().find((item) => item.id === safeId) ?? null;
    if (listMatch) {
      this.detailNotification.set(listMatch);
      this.detailStatus.set('loaded');
      this.detailError.set(null);
    } else {
      this.detailNotification.set(null);
      this.detailStatus.set('loading');
      this.detailError.set(null);
    }

    this.notificationApi
      .getNotificationById(safeId)
      .pipe(takeUntil(this.cancelRequests$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (raw) => {
          if (requestSeq !== this.detailRequestSeq || epochAtStart !== this.authContextEpoch) {
            return;
          }
          if (!isValidAdminNotification(raw) || raw.id !== safeId) {
            if (this.detailNotification() === null) {
              this.detailStatus.set('malformed');
              this.detailError.set('Server returned an invalid notification record.');
            } else {
              this.detailError.set('Showing cached row snapshot (live refresh returned malformed payload).');
            }
            return;
          }
          this.detailNotification.set(raw);
          this.detailStatus.set('loaded');
          this.detailError.set(null);
          this.patchListItem(raw);
        },
        error: (err: unknown) => {
          if (requestSeq !== this.detailRequestSeq || epochAtStart !== this.authContextEpoch) {
            return;
          }
          const apiErr = err instanceof ApiError ? err : null;
          if (apiErr?.status === 401 || apiErr?.status === 403) {
            this.clearAllState();
            this.detailStatus.set('forbidden');
            this.detailError.set(apiErr.message || 'Administrator authorization is required.');
            return;
          }
          if (apiErr?.status === 404) {
            this.detailNotification.set(null);
            this.detailStatus.set('not-found');
            this.detailError.set(`Notification #${safeId} was not found.`);
            return;
          }
          if (this.detailNotification() === null) {
            this.detailStatus.set('error');
            this.detailError.set(apiErr?.message || 'Unable to load notification details.');
          } else {
            this.detailError.set(
              apiErr?.message || 'Showing row snapshot (live notification refresh failed).',
            );
          }
        },
      });
  }

  clearSelection(): void {
    this.detailRequestSeq += 1;
    this.selectedNotificationId.set(null);
    this.detailNotification.set(null);
    this.detailStatus.set('idle');
    this.detailError.set(null);
    this.retryFeedback.set(null);
  }

  retryDelivery(
    notificationId: number,
    simulatedOutcome?: AdminNotificationSimulatedOutcome | null,
  ): void {
    if (!this.hasAdminSession()) {
      this.clearAllState();
      return;
    }
    const safeId = parseStrictPositiveNotificationId(notificationId);
    if (safeId === null || this.retryingIds().has(safeId)) {
      return;
    }

    const current =
      this.detailNotification()?.id === safeId
        ? this.detailNotification()
        : (this.notifications().find((item) => item.id === safeId) ?? null);
    if (current) {
      const eligibility = evaluateAdminNotificationRetryEligibility(current);
      if (!eligibility.eligible) {
        this.retryFeedback.set({
          notificationId: safeId,
          kind: 'error',
          message: eligibility.reason,
          errorCode: eligibility.code,
        });
        return;
      }
    }

    const epochAtStart = this.authContextEpoch;
    this.retryFeedback.set(null);
    this.retryingIds.update((set) => {
      const next = new Set(set);
      next.add(safeId);
      return next;
    });

    this.notificationApi
      .retryAdminNotification(safeId, simulatedOutcome ?? null)
      .pipe(takeUntil(this.cancelRequests$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.removeRetryingId(safeId);
          if (epochAtStart !== this.authContextEpoch) {
            return;
          }
          if (!isValidAdminNotification(updated) || updated.id !== safeId) {
            this.retryFeedback.set({
              notificationId: safeId,
              kind: 'ambiguous',
              message:
                'Retry response was incomplete. Inspect notification before retrying again.',
            });
            return;
          }

          this.patchListItem(updated);
          if (this.selectedNotificationId() === safeId) {
            this.detailNotification.set(updated);
            this.detailStatus.set('loaded');
            this.detailError.set(null);
          }

          if (updated.deliveryStatus === 'SENT') {
            this.retryFeedback.set({
              notificationId: safeId,
              kind: 'success',
              message: `Simulated delivery succeeded on attempt #${updated.attemptCount}.`,
            });
          } else {
            const elig = evaluateAdminNotificationRetryEligibility(updated);
            this.retryFeedback.set({
              notificationId: safeId,
              kind: 'error',
              message: `Delivery attempt #${updated.attemptCount} failed (${updated.failureReason ?? 'simulated provider failure'}). ${elig.reason}`,
            });
          }
          this.refreshSummaryOnly();
        },
        error: (err: unknown) => {
          this.removeRetryingId(safeId);
          if (epochAtStart !== this.authContextEpoch) {
            return;
          }
          const apiErr = err instanceof ApiError ? err : null;
          if (apiErr?.status === 401 || apiErr?.status === 403) {
            this.clearAllState();
            this.listStatus.set('unauthorized');
            this.listError.set(apiErr.message || 'Administrator authorization is required.');
            return;
          }

          if (apiErr && (apiErr.status === 0 || apiErr.status >= 500)) {
            this.retryFeedback.set({
              notificationId: safeId,
              kind: 'ambiguous',
              message:
                'Retry outcome is unconfirmed due to a server or network interruption. Reconcile authoritative status before retrying again.',
              errorCode: apiErr.errorCode ?? undefined,
            });
            return;
          }

          this.retryFeedback.set({
            notificationId: safeId,
            kind: 'error',
            message: apiErr?.message || 'Unable to retry notification delivery.',
            errorCode: apiErr?.errorCode ?? undefined,
          });
          // Reconcile state with authoritative server record after 404/409 conflict
          this.inspectNotification(safeId);
        },
      });
  }

  dismissRetryFeedback(): void {
    this.retryFeedback.set(null);
  }

  private refreshSummaryOnly(): void {
    const epochAtStart = this.authContextEpoch;
    const summarySeq = ++this.summaryRequestSeq;
    forkJoin({
      totalNotifications: this.fetchAuthoritativeCount({ page: 0, size: 1 }),
      failedDeliveries: this.fetchAuthoritativeCount({ page: 0, size: 1, deliveryStatus: 'FAILED' }),
    })
      .pipe(takeUntil(this.cancelRequests$), takeUntilDestroyed(this.destroyRef))
      .subscribe(({ totalNotifications, failedDeliveries }) => {
        if (epochAtStart !== this.authContextEpoch || summarySeq !== this.summaryRequestSeq) {
          return;
        }
        this.lastSummaryEpoch = epochAtStart;
        this.updateSummaryFromResponses(totalNotifications, failedDeliveries);
      });
  }

  private fetchAuthoritativeCount(query: {
    readonly page: number;
    readonly size: number;
    readonly deliveryStatus?: 'FAILED';
  }): Observable<number | null> {
    const call$ = this.notificationApi.getAdminNotifications(query);
    if (!call$) {
      return of(null);
    }
    return call$.pipe(
      map((res: PageResponse<NotificationDto> | null) => {
        const validated = validateAdminNotificationPage(res);
        return validated ? validated.totalElements : null;
      }),
      catchError(() => of(null)),
    );
  }

  private updateSummaryFromResponses(
    totalCount: number | null,
    failedCount: number | null,
  ): void {
    if (totalCount !== null || failedCount !== null) {
      this.summaryCounts.set({
        totalNotifications: totalCount ?? this.summaryCounts().totalNotifications,
        failedDeliveries: failedCount ?? this.summaryCounts().failedDeliveries,
        status: 'loaded',
        error: null,
      });
      return;
    }

    const prev = this.summaryCounts();
    if (prev.totalNotifications !== null || prev.failedDeliveries !== null) {
      this.summaryCounts.set({
        ...prev,
        status: 'stale',
        error: 'Summary counters could not be refreshed.',
      });
    } else {
      this.summaryCounts.set({
        totalNotifications: null,
        failedDeliveries: null,
        status: 'unavailable',
        error: 'Notification summary counts are unavailable.',
      });
    }
  }

  private handleListFailure(
    message: string,
    failureKind: 'error' | 'malformed',
    hadLoadedRows: boolean,
  ): void {
    if (hadLoadedRows) {
      this.listStatus.set('loaded');
      this.isStale.set(true);
      this.listError.set(message);
      this.summaryCounts.update((s) => ({
        ...s,
        status: s.totalNotifications !== null ? 'stale' : 'unavailable',
      }));
    } else {
      this.listStatus.set(failureKind);
      this.listError.set(message);
      this.isStale.set(false);
    }
  }

  private patchListItem(updated: NotificationDto): void {
    this.notifications.update((list) =>
      list.some((item) => item.id === updated.id)
        ? list.map((item) => (item.id === updated.id ? updated : item))
        : list,
    );
  }

  private removeRetryingId(id: number): void {
    this.retryingIds.update((set) => {
      if (!set.has(id)) {
        return set;
      }
      const next = new Set(set);
      next.delete(id);
      return next;
    });
  }

  private hasAdminSession(): boolean {
    return (
      this.authStore.isAuthenticated() &&
      this.authStore.isAdmin() &&
      this.authStore.user() !== null
    );
  }
}
