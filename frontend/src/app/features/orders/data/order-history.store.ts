import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, Subject, switchMap } from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from './order-api.service';
import {
  DEFAULT_ORDER_HISTORY_PAGE,
  DEFAULT_ORDER_HISTORY_SIZE,
  OrderHistoryCardViewModel,
  OrderHistoryLoadState,
  OrderHistoryQuery,
} from './order-history.model';
import { mapOrderToHistoryCard } from './order-history-status.utils';
import { OrderDto } from './order.model';

type LoadTrigger =
  | { readonly cancelOnly: true }
  | {
      readonly cancelOnly: false;
      readonly query: OrderHistoryQuery;
      readonly expectedCustomerId: number;
      readonly requestEpoch: number;
      readonly isRefresh: boolean;
    };

export interface OrderHistoryPageMeta {
  readonly number: number;
  readonly size: number;
  readonly totalElements: number;
  readonly totalPages: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly empty: boolean;
}

const EMPTY_PAGE_META: OrderHistoryPageMeta = {
  number: 0,
  size: DEFAULT_ORDER_HISTORY_SIZE,
  totalElements: 0,
  totalPages: 0,
  first: true,
  last: true,
  empty: true,
};

function isValidCustomerOrder(order: unknown, expectedCustomerId: number): order is OrderDto {
  if (!order || typeof order !== 'object') {
    return false;
  }
  const candidate = order as Partial<OrderDto>;
  return (
    typeof candidate.id === 'number' &&
    Number.isSafeInteger(candidate.id) &&
    candidate.id >= 1 &&
    typeof candidate.customerId === 'number' &&
    candidate.customerId === expectedCustomerId &&
    typeof candidate.orderNumber === 'string' &&
    candidate.orderNumber.trim().length > 0 &&
    typeof candidate.finalAmount === 'number' &&
    Number.isFinite(candidate.finalAmount) &&
    Array.isArray(candidate.items)
  );
}

@Injectable()
export class OrderHistoryStore {
  private readonly orderApi = inject(OrderApiService);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _loadState = signal<OrderHistoryLoadState>('idle');
  private readonly _cards = signal<readonly OrderHistoryCardViewModel[]>([]);
  private readonly _pageMeta = signal<OrderHistoryPageMeta>(EMPTY_PAGE_META);
  private readonly _query = signal<OrderHistoryQuery>({
    page: DEFAULT_ORDER_HISTORY_PAGE,
    size: DEFAULT_ORDER_HISTORY_SIZE,
  });
  private readonly _refreshing = signal(false);
  private readonly _errorStatus = signal<number | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _outOfRangeTargetPage = signal<number | null>(null);

  private readonly loadTrigger$ = new Subject<LoadTrigger>();
  private lastSyncedEpoch: number | null = null;
  private lastCustomerId: number | null = null;

  readonly loadState = this._loadState.asReadonly();
  readonly cards = this._cards.asReadonly();
  readonly pageMeta = this._pageMeta.asReadonly();
  readonly query = this._query.asReadonly();
  readonly refreshing = this._refreshing.asReadonly();
  readonly errorStatus = this._errorStatus.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();
  readonly outOfRangeTargetPage = this._outOfRangeTargetPage.asReadonly();

  readonly isLoading = computed(() => this._loadState() === 'loading');
  readonly hasOrders = computed(() => this._cards().length > 0);
  readonly totalOrders = computed(() => this._pageMeta().totalElements);

  constructor() {
    this.loadTrigger$
      .pipe(
        switchMap((trigger) => {
          if (trigger.cancelOnly) {
            return EMPTY;
          }
          return this.orderApi.getMyOrders(trigger.query.page, trigger.query.size).pipe(
            catchError((err: unknown) => {
              if (!this.isCurrentSession(trigger.requestEpoch, trigger.expectedCustomerId)) {
                return EMPTY;
              }
              this._refreshing.set(false);
              this._cards.set([]);
              this._pageMeta.set({
                ...EMPTY_PAGE_META,
                number: trigger.query.page,
                size: trigger.query.size,
              });
              this._errorStatus.set(err instanceof ApiError ? err.status : null);
              this._errorMessage.set(
                err instanceof ApiError
                  ? err.message
                  : 'Unable to load your order history right now.',
              );
              this._loadState.set('error');
              return EMPTY;
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((pageRes) => {
        this.applyPageResponse(pageRes);
      });

    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const customerId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || customerId === null) {
          this.resetPrivateState();
          return;
        }
        if (
          (this.lastSyncedEpoch !== null && this.lastSyncedEpoch !== epoch) ||
          (this.lastCustomerId !== null && this.lastCustomerId !== customerId)
        ) {
          this.resetPrivateState();
        }
        this.lastSyncedEpoch = epoch;
        this.lastCustomerId = customerId;
      });
    });
  }

  loadPage(query: OrderHistoryQuery, options?: { readonly refresh?: boolean }): void {
    const authenticated = this.authStore.isAuthenticated();
    const customerId = this.authStore.user()?.userId ?? null;
    const epoch = this.authStore.sessionEpoch();

    if (!authenticated || customerId === null || !Number.isSafeInteger(customerId) || customerId < 1) {
      this.resetPrivateState();
      this._errorStatus.set(401);
      this._errorMessage.set('Authentication is required to view your orders.');
      this._loadState.set('error');
      return;
    }

    const previousQuery = this._query();
    const isPageChange =
      previousQuery.page !== query.page || previousQuery.size !== query.size;
    const isRefresh = options?.refresh === true && !isPageChange && this._cards().length > 0;

    this._query.set(query);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._outOfRangeTargetPage.set(null);
    this.lastSyncedEpoch = epoch;
    this.lastCustomerId = customerId;

    if (isRefresh) {
      this._refreshing.set(true);
    } else {
      // Never preserve previous page cards or another session's items during page changes.
      this._cards.set([]);
      this._refreshing.set(false);
      this._loadState.set('loading');
    }

    this.loadTrigger$.next({
      cancelOnly: false,
      query,
      expectedCustomerId: customerId,
      requestEpoch: epoch,
      isRefresh,
    });
  }

  refresh(): void {
    this.loadPage(this._query(), { refresh: true });
  }

  clearOutOfRangeRedirect(): void {
    this._outOfRangeTargetPage.set(null);
  }

  private applyPageResponse(response: PageResponse<OrderDto>): void {
    const expectedCustomerId = this.authStore.user()?.userId ?? null;
    const requestEpoch = this.authStore.sessionEpoch();
    if (
      !this.isCurrentSession(requestEpoch, expectedCustomerId ?? -1) ||
      expectedCustomerId === null
    ) {
      return;
    }

    if (
      !response ||
      !Array.isArray(response.content) ||
      typeof response.totalElements !== 'number' ||
      !Number.isFinite(response.totalElements) ||
      typeof response.totalPages !== 'number' ||
      !Number.isFinite(response.totalPages)
    ) {
      this._refreshing.set(false);
      this._cards.set([]);
      this._errorStatus.set(null);
      this._errorMessage.set('Order history payload was malformed. Please try refreshing.');
      this._loadState.set('error');
      return;
    }

    const validRecords: OrderHistoryCardViewModel[] = [];
    for (const order of response.content) {
      if (!isValidCustomerOrder(order, expectedCustomerId)) {
        this._refreshing.set(false);
        this._cards.set([]);
        this._errorStatus.set(403);
        this._errorMessage.set(
          'Order history verification failed for this account session. Refresh to retry.',
        );
        this._loadState.set('error');
        return;
      }
      validRecords.push(mapOrderToHistoryCard(order, expectedCustomerId));
    }

    const requestedQuery = this._query();
    const safeTotalPages = Math.max(0, Math.trunc(response.totalPages));
    const safeTotalElements = Math.max(0, Math.trunc(response.totalElements));
    const safeNumber =
      typeof response.number === 'number' && Number.isFinite(response.number)
        ? Math.max(0, Math.trunc(response.number))
        : requestedQuery.page;
    const safeSize =
      typeof response.size === 'number' && Number.isFinite(response.size) && response.size > 0
        ? Math.trunc(response.size)
        : requestedQuery.size;

    this._pageMeta.set({
      number: safeNumber,
      size: safeSize,
      totalElements: safeTotalElements,
      totalPages: safeTotalPages,
      first: Boolean(response.first),
      last: Boolean(response.last),
      empty: Boolean(response.empty),
    });
    this._refreshing.set(false);
    this._cards.set(validRecords);

    if (requestedQuery.page > 0 && safeTotalPages > 0 && validRecords.length === 0) {
      this._outOfRangeTargetPage.set(safeTotalPages - 1);
      this._loadState.set('loading');
      return;
    }

    this._loadState.set(validRecords.length === 0 ? 'empty' : 'loaded');
  }

  private isCurrentSession(requestEpoch: number, expectedCustomerId: number): boolean {
    return (
      this.authStore.isAuthenticated() &&
      this.authStore.sessionEpoch() === requestEpoch &&
      this.authStore.user()?.userId === expectedCustomerId
    );
  }

  private resetPrivateState(): void {
    this.loadTrigger$.next({ cancelOnly: true });
    this._cards.set([]);
    this._pageMeta.set(EMPTY_PAGE_META);
    this._loadState.set('idle');
    this._refreshing.set(false);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._outOfRangeTargetPage.set(null);
  }
}
