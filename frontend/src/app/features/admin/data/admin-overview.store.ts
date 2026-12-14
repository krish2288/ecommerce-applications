import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { Observable, Subject, takeUntil } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { NotificationApiService } from '../../notifications/data/notification-api.service';
import { OrderApiService } from '../../orders/data/order-api.service';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import {
  AdminDomainKey,
  AdminMetricSlot,
  AdminMetricStatus,
  AdminOverviewSlots,
  createInitialMetricSlot,
} from './admin-overview.model';
import {
  validateCategoriesSummary,
  validateFailedNotificationsSummary,
  validateLowStockSummary,
  validateOrderDashboardStats,
  validatePaymentStats,
  validateProductsSummary,
} from './admin-overview.utils';

function createInitialSlots(): AdminOverviewSlots {
  return {
    products: createInitialMetricSlot(),
    categories: createInitialMetricSlot(),
    orders: createInitialMetricSlot(),
    inventory: createInitialMetricSlot(),
    payments: createInitialMetricSlot(),
    notifications: createInitialMetricSlot(),
  };
}

/**
 * Route-scoped Signal store coordinating independent bounded read-only Gateway metrics
 * for `/admin/overview` with zero writes, duplicate refresh locks, stale-session protection,
 * and immediate cleanup on logout/account switch.
 */
@Injectable()
export class AdminOverviewStore {
  private readonly authStore = inject(AuthStore);
  private readonly catalogApi = inject(CatalogApiService);
  private readonly inventoryApi = inject(InventoryApiService);
  private readonly orderApi = inject(OrderApiService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly notificationApi = inject(NotificationApiService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelLoads$ = new Subject<void>();
  private readonly _slots = signal<AdminOverviewSlots>(createInitialSlots());
  private readonly _lastFullRefreshAt = signal<string | null>(null);
  private readonly _lastRefreshAttemptAt = signal<string | null>(null);

  private revision = 0;
  private lastEpoch: number | null = this.authStore.sessionEpoch();
  private lastUserId: number | null = this.authStore.user()?.userId ?? null;
  private destroyed = false;

  readonly slots = this._slots.asReadonly();
  readonly lastFullRefreshAt = this._lastFullRefreshAt.asReadonly();
  readonly lastRefreshAttemptAt = this._lastRefreshAttemptAt.asReadonly();

  readonly products = computed(() => this._slots().products);
  readonly categories = computed(() => this._slots().categories);
  readonly orders = computed(() => this._slots().orders);
  readonly inventory = computed(() => this._slots().inventory);
  readonly payments = computed(() => this._slots().payments);
  readonly notifications = computed(() => this._slots().notifications);

  readonly isRefreshing = computed(() => {
    const s = this._slots();
    return (
      s.products.refreshing ||
      s.categories.refreshing ||
      s.orders.refreshing ||
      s.inventory.refreshing ||
      s.payments.refreshing ||
      s.notifications.refreshing
    );
  });

  readonly isInitialLoading = computed(() => {
    const all = Object.values(this._slots()) as AdminMetricSlot<unknown>[];
    return all.every((slot) => slot.status === 'loading' && slot.data === null);
  });

  readonly degradedDomains = computed<readonly { key: AdminDomainKey; label: string; status: AdminMetricStatus }[]>(
    () => {
      const s = this._slots();
      const labels: Record<AdminDomainKey, string> = {
        products: 'Catalog Products',
        categories: 'Catalog Categories',
        orders: 'Orders Service',
        inventory: 'Inventory Service',
        payments: 'Payments Service',
        notifications: 'Notification Delivery',
      };
      const items: { key: AdminDomainKey; label: string; status: AdminMetricStatus }[] = [];
      for (const key of Object.keys(labels) as AdminDomainKey[]) {
        const status = s[key].status;
        if (
          status === 'stale' ||
          status === 'unavailable' ||
          status === 'malformed' ||
          status === 'unauthorized'
        ) {
          items.push({ key, label: labels[key], status });
        }
      }
      return items;
    },
  );

  readonly loadedDomainCount = computed(() => {
    const all = Object.values(this._slots()) as AdminMetricSlot<unknown>[];
    return all.filter((slot) => slot.status === 'loaded').length;
  });

  readonly allDomainsVerified = computed(() => {
    const all = Object.values(this._slots()) as AdminMetricSlot<unknown>[];
    return all.every((slot) => slot.status === 'loaded' && !slot.refreshing);
  });

  readonly hasPartialDegradation = computed(() => {
    const degraded = this.degradedDomains().length;
    return degraded > 0 && degraded < 6;
  });

  readonly hasTotalOutage = computed(() => this.degradedDomains().length === 6);

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const isAdmin = this.authStore.isAdmin();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || !isAdmin || userId === null) {
          this.resetSessionState();
          return;
        }
        if (this.lastEpoch !== epoch || this.lastUserId !== userId) {
          this.resetSessionState();
          this.lastEpoch = epoch;
          this.lastUserId = userId;
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.revision += 1;
      this.cancelLoads$.next();
      this.cancelLoads$.complete();
      this._slots.set(createInitialSlots());
      this._lastFullRefreshAt.set(null);
      this._lastRefreshAttemptAt.set(null);
    });
  }

  loadOverview(): void {
    this.syncSessionBoundary();
    if (this.isRefreshing()) {
      return;
    }

    const requestEpoch = this.authStore.sessionEpoch();
    const requestUserId = this.authStore.user()?.userId ?? null;
    if (!this.isAuthorizedAdminSession() || requestUserId === null) {
      this.resetSessionState();
      this.markAllUnauthorized(403, 'Administrator authorization required.');
      return;
    }

    this.revision += 1;
    const requestRevision = this.revision;

    this.fetchSlot(
      'products',
      this.catalogApi.getProductSummaryPage(1),
      validateProductsSummary,
      requestEpoch,
      requestUserId,
      requestRevision,
    );
    this.fetchSlot(
      'categories',
      this.catalogApi.getCategories(),
      validateCategoriesSummary,
      requestEpoch,
      requestUserId,
      requestRevision,
    );
    this.fetchSlot(
      'orders',
      this.orderApi.getDashboardStats(),
      validateOrderDashboardStats,
      requestEpoch,
      requestUserId,
      requestRevision,
    );
    this.fetchSlot(
      'inventory',
      this.inventoryApi.getLowStockItems(),
      validateLowStockSummary,
      requestEpoch,
      requestUserId,
      requestRevision,
    );
    this.fetchSlot(
      'payments',
      this.paymentApi.getPaymentStats(),
      validatePaymentStats,
      requestEpoch,
      requestUserId,
      requestRevision,
    );
    this.fetchSlot(
      'notifications',
      this.notificationApi.getAdminNotifications({
        page: 0,
        size: 1,
        deliveryStatus: 'FAILED',
      }),
      validateFailedNotificationsSummary,
      requestEpoch,
      requestUserId,
      requestRevision,
    );
  }

  private fetchSlot<K extends AdminDomainKey, Raw>(
    key: K,
    source$: Observable<Raw>,
    validator: (raw: Raw) => NonNullable<AdminOverviewSlots[K]['data']> | null,
    epoch: number,
    userId: number,
    revision: number,
  ): void {
    this.setSlotLoading(key);

    source$.pipe(takeUntil(this.cancelLoads$)).subscribe({
      next: (raw) => {
        if (this.isStaleRequest(epoch, userId, revision)) {
          return;
        }
        const validated = validator(raw);
        if (validated === null) {
          this._lastRefreshAttemptAt.set(new Date().toISOString());
          this.updateSlot(key, {
            status: 'malformed',
            refreshing: false,
            data: null,
            lastUpdatedAt: null,
            errorMessage: 'Endpoint returned an unexpected or inconsistent payload format.',
            httpStatus: 200,
          } as AdminOverviewSlots[K]);
          return;
        }
        const nowIso = new Date().toISOString();
        this._lastRefreshAttemptAt.set(nowIso);
        this.updateSlot(key, {
          status: 'loaded',
          refreshing: false,
          data: validated,
          lastUpdatedAt: nowIso,
          errorMessage: null,
          httpStatus: 200,
        } as AdminOverviewSlots[K]);
        if (this.allDomainsVerified()) {
          this._lastFullRefreshAt.set(nowIso);
        }
      },
      error: (err: unknown) => {
        if (this.isStaleRequest(epoch, userId, revision)) {
          return;
        }
        const httpStatus = err instanceof ApiError ? err.status || null : null;
        const rawMessage =
          err instanceof ApiError ? err.message : 'Service unavailable right now.';

        if (httpStatus === 401 || httpStatus === 403) {
          this.markAllUnauthorized(
            httpStatus,
            rawMessage || 'Administrator permission denied by Gateway.',
          );
          return;
        }

        this._lastRefreshAttemptAt.set(new Date().toISOString());
        const current = this._slots()[key];
        if (current.data !== null) {
          this.updateSlot(key, {
            ...current,
            status: 'stale',
            refreshing: false,
            errorMessage: `Refresh failed — showing last verified value (${rawMessage}).`,
            httpStatus,
          } as AdminOverviewSlots[K]);
          return;
        }

        this.updateSlot(key, {
          status: 'unavailable',
          refreshing: false,
          data: null,
          lastUpdatedAt: null,
          errorMessage: rawMessage,
          httpStatus,
        } as AdminOverviewSlots[K]);
      },
    });
  }

  private setSlotLoading<K extends AdminDomainKey>(key: K): void {
    const prev = this._slots()[key];
    this.updateSlot(key, {
      ...prev,
      status: prev.data !== null ? prev.status : 'loading',
      refreshing: true,
      errorMessage: prev.data !== null ? prev.errorMessage : null,
    } as AdminOverviewSlots[K]);
  }

  private updateSlot<K extends AdminDomainKey>(key: K, nextSlot: AdminOverviewSlots[K]): void {
    this._slots.update((current) => ({
      ...current,
      [key]: nextSlot,
    }));
  }

  private markAllUnauthorized(httpStatus: number, errorMessage: string): void {
    this.revision += 1;
    this.cancelLoads$.next();
    this._lastFullRefreshAt.set(null);
    this._lastRefreshAttemptAt.set(null);
    const unauthSlot = <T>(): AdminMetricSlot<T> => ({
      status: 'unauthorized',
      refreshing: false,
      data: null,
      lastUpdatedAt: null,
      errorMessage,
      httpStatus,
    });
    this._slots.set({
      products: unauthSlot(),
      categories: unauthSlot(),
      orders: unauthSlot(),
      inventory: unauthSlot(),
      payments: unauthSlot(),
      notifications: unauthSlot(),
    });
  }

  private isAuthorizedAdminSession(): boolean {
    return (
      this.authStore.isAuthenticated() &&
      this.authStore.isAdmin() &&
      this.authStore.getValidToken() !== null
    );
  }

  private isStaleRequest(epoch: number, userId: number, revision: number): boolean {
    return (
      this.destroyed ||
      revision !== this.revision ||
      !this.isAuthorizedAdminSession() ||
      this.authStore.sessionEpoch() !== epoch ||
      this.authStore.user()?.userId !== userId
    );
  }

  private syncSessionBoundary(): void {
    const authenticated = this.authStore.isAuthenticated();
    const isAdmin = this.authStore.isAdmin();
    const epoch = this.authStore.sessionEpoch();
    const userId = this.authStore.user()?.userId ?? null;
    if (!authenticated || !isAdmin || userId === null) {
      this.resetSessionState();
      return;
    }
    if (this.lastEpoch !== epoch || this.lastUserId !== userId) {
      this.resetSessionState();
      this.lastEpoch = epoch;
      this.lastUserId = userId;
    }
  }

  private resetSessionState(): void {
    this.revision += 1;
    this.cancelLoads$.next();
    this._slots.set(createInitialSlots());
    this._lastFullRefreshAt.set(null);
    this._lastRefreshAttemptAt.set(null);
  }
}
