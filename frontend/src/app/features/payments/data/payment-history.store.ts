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
import { PaymentApiService } from './payment-api.service';
import {
  DEFAULT_PAYMENT_HISTORY_PAGE,
  DEFAULT_PAYMENT_HISTORY_SIZE,
  PaymentHistoryCardViewModel,
  PaymentHistoryLoadState,
  PaymentHistoryQuery,
} from './payment-history.model';
import {
  isValidCustomerPaymentRecord,
  mapPaymentToHistoryCard,
} from './payment-ledger.utils';
import { PaymentDto } from './payment.model';

type LoadTrigger =
  | { readonly cancelOnly: true }
  | {
      readonly cancelOnly: false;
      readonly query: PaymentHistoryQuery;
      readonly expectedCustomerId: number;
      readonly requestEpoch: number;
      readonly isRefresh: boolean;
    };

export interface PaymentHistoryPageMeta {
  readonly number: number;
  readonly size: number;
  readonly totalElements: number;
  readonly totalPages: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly empty: boolean;
}

const EMPTY_PAGE_META: PaymentHistoryPageMeta = {
  number: 0,
  size: DEFAULT_PAYMENT_HISTORY_SIZE,
  totalElements: 0,
  totalPages: 0,
  first: true,
  last: true,
  empty: true,
};

/**
 * Route-scoped read-only Signal store for `/account/payments`.
 * Loads `GET /api/payments/my` with `switchMap` cancellation, enforces customer
 * ownership and monetary consistency on every record, isolates state across
 * `sessionEpoch` / user changes, and handles out-of-range page recovery cleanly.
 */
@Injectable()
export class PaymentHistoryStore {
  private readonly paymentApi = inject(PaymentApiService);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _loadState = signal<PaymentHistoryLoadState>('idle');
  private readonly _cards = signal<readonly PaymentHistoryCardViewModel[]>([]);
  private readonly _pageMeta = signal<PaymentHistoryPageMeta>(EMPTY_PAGE_META);
  private readonly _query = signal<PaymentHistoryQuery>({
    page: DEFAULT_PAYMENT_HISTORY_PAGE,
    size: DEFAULT_PAYMENT_HISTORY_SIZE,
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
  readonly hasPayments = computed(() => this._cards().length > 0);
  readonly totalPayments = computed(() => this._pageMeta().totalElements);

  constructor() {
    this.loadTrigger$
      .pipe(
        switchMap((trigger) => {
          if (trigger.cancelOnly) {
            return EMPTY;
          }
          return this.paymentApi.getMyPayments(trigger.query.page, trigger.query.size).pipe(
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
                  : 'Unable to load your payment history right now.',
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

    this.destroyRef.onDestroy(() => {
      this.resetPrivateState();
      this.loadTrigger$.complete();
    });
  }

  loadPage(query: PaymentHistoryQuery, options?: { readonly refresh?: boolean }): void {
    const authenticated = this.authStore.isAuthenticated();
    const customerId = this.authStore.user()?.userId ?? null;
    const epoch = this.authStore.sessionEpoch();

    if (
      !authenticated ||
      customerId === null ||
      !Number.isSafeInteger(customerId) ||
      customerId < 1
    ) {
      this.resetPrivateState();
      this._errorStatus.set(401);
      this._errorMessage.set('Authentication is required to view your payment history.');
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
      // Never retain previous page cards or another session's payment records while loading.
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

  private applyPageResponse(response: PageResponse<PaymentDto>): void {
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
      this._errorMessage.set('Payment history payload was malformed. Please try refreshing.');
      this._loadState.set('error');
      return;
    }

    const requestedQuery = this._query();
    if (response.content.length > requestedQuery.size) {
      this._refreshing.set(false);
      this._cards.set([]);
      this._errorStatus.set(null);
      this._errorMessage.set('Payment history returned more items than requested page size.');
      this._loadState.set('error');
      return;
    }

    const validRecords: PaymentHistoryCardViewModel[] = [];
    const seenPaymentIds = new Set<number>();
    const seenPaymentRefs = new Set<string>();
    for (const rawPayment of response.content) {
      const candidate = rawPayment as Partial<PaymentDto> | null | undefined;
      if (
        candidate &&
        typeof candidate === 'object' &&
        typeof candidate.customerId === 'number' &&
        candidate.customerId !== expectedCustomerId
      ) {
        this._refreshing.set(false);
        this._cards.set([]);
        this._errorStatus.set(403);
        this._errorMessage.set(
          'Payment history ownership verification failed for this account session.',
        );
        this._loadState.set('error');
        return;
      }

      if (!isValidCustomerPaymentRecord(rawPayment, expectedCustomerId)) {
        this._refreshing.set(false);
        this._cards.set([]);
        this._errorStatus.set(null);
        this._errorMessage.set(
          'Payment history returned incomplete or inconsistent monetary data. Please try refreshing.',
        );
        this._loadState.set('error');
        return;
      }

      if (seenPaymentIds.has(rawPayment.id) || seenPaymentRefs.has(rawPayment.paymentReference)) {
        this._refreshing.set(false);
        this._cards.set([]);
        this._errorStatus.set(null);
        this._errorMessage.set(
          'Payment history returned duplicate payment identifiers. Please try refreshing.',
        );
        this._loadState.set('error');
        return;
      }
      seenPaymentIds.add(rawPayment.id);
      seenPaymentRefs.add(rawPayment.paymentReference);

      const normalized: PaymentDto = {
        ...rawPayment,
        transactions: Array.isArray(rawPayment.transactions) ? rawPayment.transactions : [],
        refunds: Array.isArray(rawPayment.refunds) ? rawPayment.refunds : [],
      };
      validRecords.push(mapPaymentToHistoryCard(normalized, expectedCustomerId));
    }

    const safeTotalPages = Math.max(0, Math.trunc(response.totalPages));
    const safeTotalElements = Math.max(0, Math.trunc(response.totalElements));
    if (safeTotalElements < validRecords.length) {
      this._refreshing.set(false);
      this._cards.set([]);
      this._errorStatus.set(null);
      this._errorMessage.set('Payment history pagination metadata was inconsistent.');
      this._loadState.set('error');
      return;
    }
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

    if (requestedQuery.page > 0 && validRecords.length === 0) {
      this._outOfRangeTargetPage.set(safeTotalPages > 0 ? safeTotalPages - 1 : 0);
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
