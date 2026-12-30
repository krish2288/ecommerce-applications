import { DOCUMENT } from '@angular/common';
import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { Subject, Subscription, takeUntil } from 'rxjs';
import { parsePositiveId } from '../../../core/utils/positive-id';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { NotificationApiService } from './notification-api.service';
import {
  NotificationDropdownStatus,
  NotificationDto,
  NotificationIndicatorStatus,
  NotificationUnreadCountState,
} from './notification.model';
import {
  hasUniqueNotifications,
  isValidCustomerNotification,
  parseStrictUnreadCount,
} from './notification.utils';

const BOUNDED_POLL_INTERVAL_MS = 60_000;
const MAX_BOUNDED_POLL_CYCLES = 240;
const DROPDOWN_PREVIEW_SIZE = 5;

/**
 * Auth-scoped root store driving the header unread-notification badge and compact recent
 * notification dropdown via `NotificationApiService`, keeping Notification Center and header
 * state synchronized cleanly across read mutations, bounded visibility-aware polling,
 * `sessionEpoch` switches, and logout.
 */
@Injectable({ providedIn: 'root' })
export class NotificationIndicatorStore {
  private readonly notificationApi = inject(NotificationApiService);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly doc = inject(DOCUMENT, { optional: true });

  private readonly _unreadCount = signal<number | null>(null);
  private readonly _unreadCountState = signal<NotificationUnreadCountState>('idle');
  private readonly _status = signal<NotificationIndicatorStatus>('idle');
  private readonly _errorMessage = signal<string | null>(null);

  private readonly _recentNotifications = signal<readonly NotificationDto[]>([]);
  private readonly _dropdownStatus = signal<NotificationDropdownStatus>('idle');
  private readonly _dropdownError = signal<string | null>(null);
  private readonly _pendingReadIds = signal<ReadonlySet<number>>(new Set());
  private readonly _markingAll = signal(false);
  private readonly _mutationError = signal<string | null>(null);
  private readonly _syncRevision = signal(0);

  private unreadSub: Subscription | null = null;
  private dropdownSub: Subscription | null = null;
  private readonly cancelMutations$ = new Subject<void>();
  private readonly cancelSingleReads$ = new Subject<void>();
  private pollTimerId: ReturnType<typeof setInterval> | null = null;
  private pollCycleCount = 0;

  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;
  private dropdownSyncedEpoch: number | null = null;
  private dropdownSyncedUserId: number | null = null;
  private unreadMutationVersion = 0;
  private dropdownMutationVersion = 0;
  private bulkMutationEpoch = 0;

  readonly unreadCount = this._unreadCount.asReadonly();
  readonly unreadCountState = this._unreadCountState.asReadonly();
  readonly status = this._status.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();

  readonly recentNotifications = this._recentNotifications.asReadonly();
  readonly dropdownStatus = this._dropdownStatus.asReadonly();
  readonly dropdownError = this._dropdownError.asReadonly();
  readonly pendingReadIds = this._pendingReadIds.asReadonly();
  readonly markingAll = this._markingAll.asReadonly();
  readonly mutationError = this._mutationError.asReadonly();
  readonly syncRevision = this._syncRevision.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');
  readonly hasUnread = computed(
    () => this._unreadCountState() === 'authoritative' && (this._unreadCount() ?? 0) > 0,
  );
  readonly isDropdownLoading = computed(() => this._dropdownStatus() === 'loading');

  private readonly visibilityHandler = (): void => {
    if (!this.authStore.isAuthenticated()) {
      this.stopPolling();
      return;
    }
    if (this.doc?.visibilityState === 'visible') {
      if (this._status() !== 'loading' && !this.hasActiveReadMutations()) {
        this.refresh();
      }
      this.ensureVisibilityPolling();
    } else {
      this.stopPolling();
    }
  };

  constructor() {
    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('visibilitychange', this.visibilityHandler);
    }

    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || userId === null) {
          this.resetLocalState();
          return;
        }
        if (
          this.lastSyncedEpoch !== null &&
          (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId)
        ) {
          this.resetLocalState();
        }
        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
          this.refresh();
          this.ensureVisibilityPolling();
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      if (this.doc && typeof this.doc.removeEventListener === 'function') {
        this.doc.removeEventListener('visibilitychange', this.visibilityHandler);
      }
      this.resetLocalState();
    });
  }

  currentMutationVersion(): number {
    return this.unreadMutationVersion;
  }

  hasActiveReadMutations(): boolean {
    return this._pendingReadIds().size > 0 || this._markingAll();
  }

  refresh(silent = false): void {
    if (!this.authStore.isAuthenticated()) {
      this.resetLocalState();
      return;
    }

    const requestEpoch = this.authStore.sessionEpoch();
    const expectedUserId = this.authStore.user()?.userId;
    if (expectedUserId === undefined) {
      this.resetLocalState();
      return;
    }

    const startUnreadVersion = this.unreadMutationVersion;
    this.unreadSub?.unsubscribe();
    if (!silent || this._unreadCount() === null) {
      this._status.set('loading');
      if (this._unreadCountState() === 'idle' || this._unreadCountState() === 'unavailable') {
        this._unreadCountState.set('loading');
      }
    }
    this._errorMessage.set(null);

    this.unreadSub = this.notificationApi.getUnreadCount().subscribe({
      next: (dto) => {
        if (this.isStaleSession(requestEpoch, expectedUserId)) {
          return;
        }
        if (this.unreadMutationVersion !== startUnreadVersion || this.hasActiveReadMutations()) {
          if (!this.hasActiveReadMutations()) {
            this.refresh(true);
          }
          return;
        }
        const parsedCount = parseStrictUnreadCount(dto);
        if (parsedCount === null) {
          this._unreadCount.set(null);
          this._unreadCountState.set('unavailable');
          this._errorMessage.set('Unread notification count returned an unexpected format.');
          this._status.set('error');
          return;
        }
        this._unreadCount.set(parsedCount);
        this._unreadCountState.set('authoritative');
        this._status.set('loaded');
        this._errorMessage.set(null);
      },
      error: (err: unknown) => {
        if (this.isStaleSession(requestEpoch, expectedUserId)) {
          return;
        }
        if (this.unreadMutationVersion !== startUnreadVersion) {
          if (!this.hasActiveReadMutations()) {
            this.refresh(true);
          }
          return;
        }
        const errStatus = err instanceof ApiError ? err.status : null;
        const message =
          err instanceof ApiError ? err.message : 'Unable to check unread notifications.';
        if (errStatus === 401 || errStatus === 403 || this._unreadCount() === null) {
          this.markUnreadCountUnavailable(requestEpoch, expectedUserId, message);
          return;
        }
        this.markUnreadCountStaleOrUnavailable(requestEpoch, expectedUserId, message);
      },
    });
  }

  loadRecentForDropdown(force = false): void {
    if (!this.authStore.isAuthenticated()) {
      this.resetLocalState();
      return;
    }

    const requestEpoch = this.authStore.sessionEpoch();
    const expectedUserId = this.authStore.user()?.userId;
    if (expectedUserId === undefined) {
      this.resetLocalState();
      return;
    }

    if (
      this._dropdownStatus() === 'loading' ||
      (!force &&
        this._dropdownStatus() === 'loaded' &&
        this.dropdownSyncedEpoch === requestEpoch &&
        this.dropdownSyncedUserId === expectedUserId)
    ) {
      return;
    }

    const startDropdownVersion = this.dropdownMutationVersion;
    this.dropdownSub?.unsubscribe();
    this._dropdownStatus.set('loading');
    this._dropdownError.set(null);
    this._mutationError.set(null);

    this.dropdownSub = this.notificationApi
      .getNotifications({
        page: 0,
        size: DROPDOWN_PREVIEW_SIZE,
        type: null,
        unreadOnly: false,
      })
      .subscribe({
        next: (page) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          if (this.dropdownMutationVersion !== startDropdownVersion) {
            this.loadRecentForDropdown(true);
            return;
          }
          if (!page || !Array.isArray(page.content)) {
            this._dropdownError.set('Unable to verify recent notifications.');
            this._dropdownStatus.set('error');
            return;
          }
          const valid: NotificationDto[] = [];
          for (const entry of page.content) {
            if (!isValidCustomerNotification(entry, expectedUserId)) {
              this._dropdownError.set(
                'Notification ownership or payload integrity check failed.',
              );
              this._dropdownStatus.set('error');
              return;
            }
            valid.push(entry);
          }
          if (!hasUniqueNotifications(valid)) {
            this._dropdownError.set('Duplicate notification entries detected.');
            this._dropdownStatus.set('error');
            return;
          }
          this._recentNotifications.set(valid);
          this.dropdownSyncedEpoch = requestEpoch;
          this.dropdownSyncedUserId = expectedUserId;
          this._dropdownStatus.set('loaded');
        },
        error: (err: unknown) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          const message =
            err instanceof ApiError ? err.message : 'Unable to load recent notifications.';
          this._dropdownError.set(message);
          this._dropdownStatus.set('error');
        },
      });
  }

  markOneRead(notificationId: number): void {
    this.executeMarkAsRead(notificationId);
  }

  executeMarkAsRead(
    notificationId: number,
    options: {
      wasUnreadHint?: boolean;
      useIndicatorMutationError?: boolean;
      onSuccess?: (updated: NotificationDto, wasUnread: boolean) => void;
      onError?: (message: string) => void;
    } = {},
  ): void {
    const safeId = parsePositiveId(notificationId);
    const expectedUserId = this.authStore.user()?.userId;
    const requestEpoch = this.authStore.sessionEpoch();
    if (
      safeId === null ||
      !this.authStore.isAuthenticated() ||
      expectedUserId === undefined ||
      this._pendingReadIds().has(safeId) ||
      this._markingAll()
    ) {
      return;
    }

    const existing = this._recentNotifications().find((item) => item.id === safeId);
    if (existing?.readStatus) {
      return;
    }

    const wasUnread = options.wasUnreadHint ?? (existing ? !existing.readStatus : true);
    const startBulkEpoch = this.bulkMutationEpoch;
    if (options.useIndicatorMutationError !== false) {
      this._mutationError.set(null);
    }
    this.setPendingReadId(safeId, true);
    this.unreadMutationVersion += 1;

    this.notificationApi
      .markAsRead(safeId)
      .pipe(takeUntil(this.cancelMutations$), takeUntil(this.cancelSingleReads$))
      .subscribe({
        next: (updated) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          this.setPendingReadId(safeId, false);
          if (!isValidCustomerNotification(updated, expectedUserId)) {
            const invalidMsg = 'Returned notification failed ownership or shape validation.';
            if (options.useIndicatorMutationError !== false) {
              this._mutationError.set(invalidMsg);
            }
            options.onError?.(invalidMsg);
            return;
          }
          this.reconcileSingleRead(
            updated,
            wasUnread,
            requestEpoch,
            expectedUserId,
            startBulkEpoch,
          );
          options.onSuccess?.(updated, wasUnread);
        },
        error: (err: unknown) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          this.setPendingReadId(safeId, false);
          const msg =
            err instanceof ApiError
              ? err.message
              : 'Unable to mark this notification as read right now.';
          if (options.useIndicatorMutationError !== false) {
            this._mutationError.set(msg);
          }
          options.onError?.(msg);
        },
      });
  }

  markAllRead(): void {
    this.executeMarkAllRead();
  }

  executeMarkAllRead(
    options: {
      useIndicatorMutationError?: boolean;
      skipPostRefresh?: boolean;
      onSuccess?: (updatedCount: number | null) => void;
      onError?: (message: string) => void;
    } = {},
  ): void {
    const expectedUserId = this.authStore.user()?.userId;
    const requestEpoch = this.authStore.sessionEpoch();
    if (
      !this.authStore.isAuthenticated() ||
      expectedUserId === undefined ||
      this._markingAll()
    ) {
      return;
    }

    if (options.useIndicatorMutationError !== false) {
      this._mutationError.set(null);
    }
    this._markingAll.set(true);
    this.unreadMutationVersion += 1;

    this.notificationApi
      .markAllAsRead()
      .pipe(takeUntil(this.cancelMutations$))
      .subscribe({
        next: (res) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          this._markingAll.set(false);
          const updatedCount =
            res &&
            typeof res.updated === 'number' &&
            Number.isSafeInteger(res.updated) &&
            res.updated >= 0
              ? res.updated
              : null;
          this.reconcileMarkAllRead(updatedCount ?? 0, requestEpoch, expectedUserId);
          options.onSuccess?.(updatedCount);
          if (!options.skipPostRefresh) {
            this.refresh(true);
            if (this._dropdownStatus() === 'loaded') {
              this.loadRecentForDropdown(true);
            }
          }
        },
        error: (err: unknown) => {
          if (this.isStaleSession(requestEpoch, expectedUserId)) {
            return;
          }
          this._markingAll.set(false);
          const msg =
            err instanceof ApiError
              ? err.message
              : 'Unable to mark all notifications as read right now.';
          if (options.useIndicatorMutationError !== false) {
            this._mutationError.set(msg);
          }
          options.onError?.(msg);
        },
      });
  }

  reconcileUnreadCount(
    count: number,
    expectedEpoch = this.authStore.sessionEpoch(),
    expectedUserId = this.authStore.user()?.userId,
  ): void {
    if (expectedUserId === undefined || this.isStaleSession(expectedEpoch, expectedUserId)) {
      return;
    }
    const sanitized = parseStrictUnreadCount(count);
    if (sanitized === null) {
      this.markUnreadCountUnavailable(
        expectedEpoch,
        expectedUserId,
        'Unread notification count returned an unexpected format.',
      );
      return;
    }
    this._unreadCount.set(sanitized);
    this._unreadCountState.set('authoritative');
    this._status.set('loaded');
    this._errorMessage.set(null);
  }

  markUnreadCountUnavailable(
    expectedEpoch = this.authStore.sessionEpoch(),
    expectedUserId = this.authStore.user()?.userId,
    message = 'Unread notification count is currently unavailable.',
  ): void {
    if (expectedUserId === undefined || this.isStaleSession(expectedEpoch, expectedUserId)) {
      return;
    }
    this._unreadCount.set(null);
    this._unreadCountState.set('unavailable');
    this._status.set('error');
    this._errorMessage.set(message);
  }

  markUnreadCountStaleOrUnavailable(
    expectedEpoch = this.authStore.sessionEpoch(),
    expectedUserId = this.authStore.user()?.userId,
    message = 'Unable to verify current unread notification count.',
  ): void {
    if (expectedUserId === undefined || this.isStaleSession(expectedEpoch, expectedUserId)) {
      return;
    }
    if (
      this._unreadCount() !== null &&
      (this._unreadCountState() === 'authoritative' || this._unreadCountState() === 'stale')
    ) {
      this._unreadCountState.set('stale');
      this._status.set('error');
      this._errorMessage.set(message);
      return;
    }
    this.markUnreadCountUnavailable(expectedEpoch, expectedUserId, message);
  }

  reconcileSingleRead(
    updated: NotificationDto,
    wasUnread: boolean,
    expectedEpoch = this.authStore.sessionEpoch(),
    expectedUserId = this.authStore.user()?.userId,
    expectedBulkEpoch = this.bulkMutationEpoch,
  ): void {
    if (expectedUserId === undefined || this.isStaleSession(expectedEpoch, expectedUserId)) {
      return;
    }
    this.unreadMutationVersion += 1;
    this.dropdownMutationVersion += 1;

    this._recentNotifications.update((items) =>
      items.map((item) => (item.id === updated.id ? updated : item)),
    );

    if (
      expectedBulkEpoch === this.bulkMutationEpoch &&
      this._unreadCountState() === 'authoritative' &&
      wasUnread &&
      updated.readStatus
    ) {
      this._unreadCount.update((prev) => (prev === null ? null : Math.max(0, prev - 1)));
    }
    this._syncRevision.update((n) => n + 1);
  }

  reconcileMarkAllRead(
    _updatedCount: number,
    expectedEpoch = this.authStore.sessionEpoch(),
    expectedUserId = this.authStore.user()?.userId,
  ): void {
    if (expectedUserId === undefined || this.isStaleSession(expectedEpoch, expectedUserId)) {
      return;
    }
    this.bulkMutationEpoch += 1;
    this.unreadMutationVersion += 1;
    this.dropdownMutationVersion += 1;
    this.cancelSingleReads$.next();
    this._pendingReadIds.set(new Set());

    const nowIso = new Date().toISOString();
    this._recentNotifications.update((items) =>
      items.map((item) =>
        item.readStatus
          ? item
          : { ...item, readStatus: true, readAt: item.readAt ?? nowIso },
      ),
    );
    this._unreadCount.set(0);
    this._unreadCountState.set('authoritative');
    this._status.set('loaded');
    this._errorMessage.set(null);
    this._syncRevision.update((n) => n + 1);
  }

  private setPendingReadId(id: number, active: boolean): void {
    this._pendingReadIds.update((prev) => {
      const next = new Set(prev);
      if (active) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  private ensureVisibilityPolling(): void {
    if (this.pollTimerId !== null) {
      return;
    }
    if (!this.authStore.isAuthenticated()) {
      return;
    }
    if (this.doc && this.doc.visibilityState === 'hidden') {
      return;
    }
    this.pollCycleCount = 0;
    this.pollTimerId = setInterval(() => {
      if (
        !this.authStore.isAuthenticated() ||
        this.pollCycleCount >= MAX_BOUNDED_POLL_CYCLES ||
        (this.doc && this.doc.visibilityState === 'hidden')
      ) {
        this.stopPolling();
        return;
      }
      this.pollCycleCount += 1;
      if (this._status() !== 'loading' && !this.hasActiveReadMutations()) {
        this.refresh();
      }
    }, BOUNDED_POLL_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimerId !== null) {
      clearInterval(this.pollTimerId);
      this.pollTimerId = null;
    }
    this.pollCycleCount = 0;
  }

  private isStaleSession(requestEpoch: number, expectedUserId: number): boolean {
    return (
      this.authStore.sessionEpoch() !== requestEpoch ||
      !this.authStore.isAuthenticated() ||
      this.authStore.user()?.userId !== expectedUserId
    );
  }

  private resetLocalState(): void {
    this.stopPolling();
    this.unreadSub?.unsubscribe();
    this.unreadSub = null;
    this.dropdownSub?.unsubscribe();
    this.dropdownSub = null;
    this.cancelMutations$.next();
    this.cancelSingleReads$.next();

    this.lastSyncedEpoch = null;
    this.lastSyncedUserId = null;
    this.dropdownSyncedEpoch = null;
    this.dropdownSyncedUserId = null;
    this.unreadMutationVersion += 1;
    this.dropdownMutationVersion += 1;
    this.bulkMutationEpoch += 1;

    this._unreadCount.set(null);
    this._unreadCountState.set('idle');
    this._status.set('idle');
    this._errorMessage.set(null);
    this._recentNotifications.set([]);
    this._dropdownStatus.set('idle');
    this._dropdownError.set(null);
    this._pendingReadIds.set(new Set());
    this._markingAll.set(false);
    this._mutationError.set(null);
  }
}
