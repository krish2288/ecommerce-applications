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
import {
  catchError,
  forkJoin,
  map,
  Observable,
  of,
  Subject,
  switchMap,
  takeUntil,
} from 'rxjs';
import { PageResponse } from '../../../core/api/page-response.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from '../../payments/data/payment-api.service';
import {
  PaymentDetailRefundSyncState,
  PaymentMonetarySummary,
} from '../../payments/data/payment-history.model';
import {
  buildPaymentMonetarySummary,
  describePaymentLedgerStatus,
  describePaymentSyncStatus,
  parseStrictPaymentId,
  resolvePaymentTimestampInfo,
} from '../../payments/data/payment-ledger.utils';
import {
  AdminRefundOperationLookupDto,
  PaymentDto,
  PaymentRefundDto,
} from '../../payments/data/payment.model';
import { describePaymentMethodLabel } from '../../payments/data/payment-status.utils';
import {
  AdminPaymentAttentionItem,
  AdminPaymentMonetaryView,
  AdminPaymentOrderVerification,
  AdminPaymentQuery,
  AdminPaymentStatsSummary,
  AdminRefundEligibility,
  AdminRefundMode,
  AdminRefundMutationNotice,
  AdminRefundTotalsBreakdown,
  AdminTransactionLedgerVerification,
  DEFAULT_ADMIN_PAYMENT_PAGE_SIZE,
} from './admin-payment.model';
import {
  buildAdminPaymentMonetarySummary,
  computeAdminRefundTotalsBreakdown,
  createRefundIdempotencyKey,
  evaluateAdminPaymentOrderLink,
  evaluateAdminRefundEligibility,
  isStructurallyValidAdminPayment,
  isValidAdminOrderForVerification,
  reconcileAdminPaymentRefunds,
  resolveAdminOperationalAttention,
  validateAdminPaymentPage,
  validateAdminPaymentStats,
  validateRefundReasonInput,
  verifyAdminTransactionLedger,
} from './admin-payment.utils';
import {
  AdminRefundMutationRegistry,
  UnresolvedRefundMutationRecord,
} from './admin-refund-mutation-registry.service';

export type AdminPaymentListStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'error'
  | 'malformed'
  | 'unauthorized';

export type AdminPaymentDetailStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'not-found'
  | 'invalid-id'
  | 'forbidden'
  | 'error'
  | 'malformed';

export type AdminPaymentStatsStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'stale'
  | 'unavailable'
  | 'malformed'
  | 'unauthorized';

interface CapturedAdminSession {
  readonly epoch: number;
  readonly userId: number;
  readonly email: string;
}

/**
 * Route-scoped read-only Signal store for `/admin/payments` and `/admin/payments/:paymentId`.
 * Separates paginated payment monitoring, aggregate statistics, single-payment inspection,
 * independent refund verification, and bounded associated-order reconciliation while enforcing
 * sessionEpoch isolation and zero browser persistence of customer financial records.
 */
export interface RefundExecutionResult {
  readonly accepted: boolean;
  readonly outcome?: 'completed' | 'replayed' | 'gateway-failed' | 'pending' | 'rejected' | 'auth-error' | 'ambiguous';
  readonly httpStatus?: number | null;
  readonly message: string;
  readonly refund?: PaymentRefundDto;
}

@Injectable()
export class AdminPaymentStore {
  private readonly authStore = inject(AuthStore);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly orderApi = inject(OrderApiService);
  private readonly refundRegistry = inject(AdminRefundMutationRegistry);
  private readonly destroyRef = inject(DestroyRef);

  private readonly cancelReads$ = new Subject<void>();
  private readonly cancelDetail$ = new Subject<void>();
  private readonly cancelMutations$ = new Subject<void>();
  private lastSessionMarker = '';
  private lastQuery: AdminPaymentQuery | null = null;
  private listRevision = 0;
  private statsRevision = 0;
  private detailRevision = 0;

  private readonly _listStatus = signal<AdminPaymentListStatus>('idle');
  private readonly _listError = signal<string | null>(null);
  private readonly _payments = signal<readonly PaymentDto[]>([]);
  private readonly _totalElements = signal(0);
  private readonly _totalPages = signal(0);
  private readonly _pageNumber = signal(0);
  private readonly _pageSize = signal<number>(DEFAULT_ADMIN_PAYMENT_PAGE_SIZE);
  private readonly _isStale = signal(false);
  private readonly _lastSyncAt = signal<string | null>(null);
  private readonly _outOfRangeRecoveryPage = signal<number | null>(null);

  private readonly _statsStatus = signal<AdminPaymentStatsStatus>('idle');
  private readonly _stats = signal<AdminPaymentStatsSummary | null>(null);
  private readonly _statsError = signal<string | null>(null);

  private readonly _selectedPaymentId = signal<number | null>(null);
  private readonly _detailStatus = signal<AdminPaymentDetailStatus>('idle');
  private readonly _detailPayment = signal<PaymentDto | null>(null);
  private readonly _detailError = signal<string | null>(null);
  private readonly _refundSync = signal<PaymentDetailRefundSyncState | null>(null);
  private readonly _orderVerification = signal<AdminPaymentOrderVerification | null>(null);
  private readonly _mutatingPaymentId = signal<number | null>(null);
  private readonly _refundNotice = signal<AdminRefundMutationNotice | null>(null);

  readonly listStatus = this._listStatus.asReadonly();
  readonly listError = this._listError.asReadonly();
  readonly payments = this._payments.asReadonly();
  readonly totalElements = this._totalElements.asReadonly();
  readonly totalPages = this._totalPages.asReadonly();
  readonly pageNumber = this._pageNumber.asReadonly();
  readonly pageSize = this._pageSize.asReadonly();
  readonly isStale = this._isStale.asReadonly();
  readonly lastSyncAt = this._lastSyncAt.asReadonly();
  readonly outOfRangeRecoveryPage = this._outOfRangeRecoveryPage.asReadonly();

  readonly statsStatus = this._statsStatus.asReadonly();
  readonly stats = this._stats.asReadonly();
  readonly statsError = this._statsError.asReadonly();

  readonly selectedPaymentId = this._selectedPaymentId.asReadonly();
  readonly detailStatus = this._detailStatus.asReadonly();
  readonly detailPayment = this._detailPayment.asReadonly();
  readonly detailError = this._detailError.asReadonly();
  readonly refundSync = this._refundSync.asReadonly();
  readonly orderVerification = this._orderVerification.asReadonly();
  readonly mutatingPaymentId = this._mutatingPaymentId.asReadonly();
  readonly isMutating = computed(() => this._mutatingPaymentId() !== null);
  readonly refundNotice = this._refundNotice.asReadonly();
  readonly refundRegistryCorrupted = this.refundRegistry.corrupted;
  readonly unresolvedRefundRecords = this.refundRegistry.records;

  readonly detailUnresolvedRefund = computed<UnresolvedRefundMutationRecord | null>(() => {
    const selectedId = this._selectedPaymentId();
    return selectedId !== null ? this.refundRegistry.getRecordForPayment(selectedId) : null;
  });

  readonly isLoading = computed(() => this._listStatus() === 'loading');

  readonly detailMonetary = computed<PaymentMonetarySummary | null>(() => {
    const pay = this._detailPayment();
    return pay ? buildPaymentMonetarySummary(pay) : null;
  });

  readonly detailMonetarySummary = computed<AdminPaymentMonetaryView | null>(() => {
    const pay = this._detailPayment();
    return pay ? buildAdminPaymentMonetarySummary(pay, this._refundSync()) : null;
  });

  readonly detailTxVerification = computed<AdminTransactionLedgerVerification | null>(() => {
    const pay = this._detailPayment();
    return pay ? verifyAdminTransactionLedger(pay) : null;
  });

  readonly detailStatusBadge = computed(() => {
    const pay = this._detailPayment();
    const ord = this._orderVerification()?.order ?? null;
    return pay ? describePaymentLedgerStatus(pay, ord) : null;
  });

  readonly detailSyncBadge = computed(() => {
    const pay = this._detailPayment();
    return pay ? describePaymentSyncStatus(pay) : null;
  });

  readonly detailMethodLabel = computed(() => {
    const pay = this._detailPayment();
    return pay ? describePaymentMethodLabel(pay.paymentMethod) : null;
  });

  readonly detailTimestampInfo = computed(() => {
    const pay = this._detailPayment();
    return pay ? resolvePaymentTimestampInfo(pay) : { timestamp: null, label: 'Transaction date' };
  });

  readonly detailRefunds = computed<readonly PaymentRefundDto[]>(() => {
    const sync = this._refundSync();
    if (sync) {
      return sync.refunds;
    }
    return this._detailPayment()?.refunds ?? [];
  });

  readonly detailRefundBreakdown = computed<AdminRefundTotalsBreakdown>(() => {
    const pay = this._detailPayment();
    const sync = this._refundSync();
    if (!pay || sync?.status === 'contradictory' || sync?.status === 'unavailable') {
      return {
        isValid: false,
        invalidReason: sync?.notice ?? 'Refund ledger verification unavailable.',
        completedCents: null,
        pendingCents: null,
        failedCents: null,
        completedCount: 0,
        pendingCount: 0,
        failedCount: 0,
      };
    }
    return computeAdminRefundTotalsBreakdown(this.detailRefunds(), {
      expectedPaymentId: pay.id,
      expectedOrderId: pay.orderId,
      expectedCurrency: pay.currency,
    });
  });

  readonly detailAttentionItems = computed<readonly AdminPaymentAttentionItem[]>(() => {
    const pay = this._detailPayment();
    const mon = this.detailMonetary();
    const monView = this.detailMonetarySummary();
    if (!pay || !mon || !monView) {
      return [];
    }
    const effectiveMon: PaymentMonetarySummary = {
      ...mon,
      isMonetaryConsistent: monView.isMonetaryConsistent,
    };
    return resolveAdminOperationalAttention(
      pay,
      effectiveMon,
      this._refundSync(),
      this._orderVerification(),
      this.detailTxVerification(),
    );
  });

  readonly detailRefundEligibility = computed<AdminRefundEligibility>(() =>
    evaluateAdminRefundEligibility(
      this._detailPayment(),
      this._refundSync(),
      this.detailRefundBreakdown(),
      this.detailMonetarySummary(),
      this._orderVerification(),
      {
        mutating: this._mutatingPaymentId() !== null,
        unresolvedBlocked: this.detailUnresolvedRefund() !== null,
        registryCorrupted: this.refundRegistry.corrupted(),
      },
    ),
  );

  constructor() {
    this.lastSessionMarker = this.computeSessionMarker();
    effect(() => {
      const marker = this.computeSessionMarker();
      const authenticated = this.authStore.isAuthenticated();
      const isAdmin = this.authStore.isAdmin();
      const userId = this.authStore.user()?.userId ?? 0;

      untracked(() => {
        if (this.lastSessionMarker !== marker || !authenticated || !isAdmin || userId < 1) {
          this.resetAllState();
        }
        this.lastSessionMarker = marker;
      });
    });

    this.destroyRef.onDestroy(() => {
      this.cancelInFlightReads();
      this.cancelReads$.complete();
      this.cancelDetail$.complete();
      this.cancelMutations$.complete();
    });
  }

  loadPaymentsAndStats(query: AdminPaymentQuery, routePaymentId: string | number | null): void {
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.handleUnauthorizedSession();
      return;
    }

    this.lastQuery = query;

    this.listRevision += 1;
    this.statsRevision += 1;
    const reqListRev = this.listRevision;
    const reqStatsRev = this.statsRevision;

    this.cancelReads$.next();
    this._outOfRangeRecoveryPage.set(null);
    this._listError.set(null);
    this._listStatus.set('loading');

    if (this._stats() === null) {
      this._statsStatus.set('loading');
    }
    this._statsError.set(null);

    const list$ = this.executeListQuery(query).pipe(takeUntil(this.cancelReads$));
    const stats$ = this.paymentApi.getPaymentStats().pipe(
      takeUntil(this.cancelReads$),
      map((raw) => ({ ok: true as const, raw })),
      catchError((err: unknown) => of({ ok: false as const, err })),
    );

    list$.subscribe({
      next: (outcome) => {
        if (this.isStaleListOutcome(session, reqListRev)) {
          return;
        }
        this.applyListOutcome(query, outcome, routePaymentId);
      },
      error: (err: unknown) => {
        if (this.isStaleListOutcome(session, reqListRev)) {
          return;
        }
        this.applyListError(err);
      },
    });

    stats$.subscribe((outcome) => {
      if (!this.isSessionCurrent(session) || reqStatsRev !== this.statsRevision) {
        return;
      }
      if (!outcome.ok) {
        if (outcome.err instanceof ApiError && (outcome.err.status === 401 || outcome.err.status === 403)) {
          this.handleUnauthorizedSession(outcome.err.status);
          return;
        }
        if (this._stats() !== null) {
          this._statsStatus.set('stale');
          this._statsError.set(
            outcome.err instanceof ApiError
              ? outcome.err.message
              : 'Payment stats refresh failed; displaying previous totals.',
          );
        } else {
          this._statsStatus.set('unavailable');
          this._statsError.set(
            outcome.err instanceof ApiError
              ? outcome.err.message
              : 'Payment statistics are currently unavailable.',
          );
        }
        return;
      }

      const parsed = validateAdminPaymentStats(outcome.raw);
      if (!parsed) {
        this._stats.set(null);
        this._statsStatus.set('malformed');
        this._statsError.set('Payment service returned invalid payment statistics.');
        return;
      }
      this._stats.set(parsed);
      this._statsError.set(null);
      this._statsStatus.set('loaded');
    });

    if (routePaymentId !== null && routePaymentId !== '') {
      this.inspectPaymentById(routePaymentId);
    }
  }

  refreshStatsOnly(): void {
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.handleUnauthorizedSession();
      return;
    }

    this.statsRevision += 1;
    const reqStatsRev = this.statsRevision;
    if (this._stats() === null) {
      this._statsStatus.set('loading');
    }
    this._statsError.set(null);

    this.paymentApi
      .getPaymentStats()
      .pipe(takeUntil(this.cancelReads$))
      .subscribe({
        next: (raw) => {
          if (!this.isSessionCurrent(session) || reqStatsRev !== this.statsRevision) {
            return;
          }
          const parsed = validateAdminPaymentStats(raw);
          if (!parsed) {
            this._stats.set(null);
            this._statsStatus.set('malformed');
            this._statsError.set('Payment service returned invalid payment statistics.');
            return;
          }
          this._stats.set(parsed);
          this._statsStatus.set('loaded');
        },
        error: (err: unknown) => {
          if (!this.isSessionCurrent(session) || reqStatsRev !== this.statsRevision) {
            return;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.handleUnauthorizedSession(err.status);
            return;
          }
          this._statsStatus.set(this._stats() !== null ? 'stale' : 'unavailable');
          this._statsError.set(
            err instanceof ApiError ? err.message : 'Unable to load payment statistics.',
          );
        },
      });
  }

  selectPaymentFromList(payment: PaymentDto): void {
    if (!this.captureAuthorizedSession()) {
      return;
    }
    this._selectedPaymentId.set(payment.id);
    this._detailPayment.set(payment);
    this._detailError.set(null);
    this._refundSync.set(null);
    this._orderVerification.set(null);
    this._detailStatus.set('loaded');
  }

  clearSelection(): void {
    this.detailRevision += 1;
    this.cancelDetail$.next();
    this._selectedPaymentId.set(null);
    this._detailPayment.set(null);
    this._detailError.set(null);
    this._refundSync.set(null);
    this._orderVerification.set(null);
    this._detailStatus.set('idle');
  }

  inspectPaymentById(rawPaymentId: string | number): void {
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.handleUnauthorizedSession();
      return;
    }

    this.detailRevision += 1;
    const reqDetailRev = this.detailRevision;
    this.cancelDetail$.next();
    this._detailError.set(null);

    const parsedId = parseStrictPaymentId(rawPaymentId);
    if (parsedId === null) {
      this._selectedPaymentId.set(null);
      this._detailPayment.set(null);
      this._refundSync.set(null);
      this._orderVerification.set(null);
      this._detailStatus.set('invalid-id');
      this._detailError.set('Payment identifier must be a positive integer.');
      return;
    }

    this._selectedPaymentId.set(parsedId);
    const currentDetail = this._detailPayment();
    const listMatch = this._payments().find((p) => p.id === parsedId) ?? null;
    if (currentDetail && currentDetail.id === parsedId) {
      this._detailStatus.set('loaded');
    } else if (listMatch) {
      this._detailPayment.set(listMatch);
      this._detailStatus.set('loaded');
    } else {
      this._detailPayment.set(null);
      this._detailStatus.set('loading');
    }

    this._refundSync.set(null);
    this._orderVerification.set({
      status: 'loading',
      order: null,
      message: null,
      hasRefundToOrderDivergence: false,
      isInventoryDeducted: false,
      linkedOrderPaymentBadge: null,
    });

    this.paymentApi
      .getPaymentById(parsedId)
      .pipe(
        takeUntil(this.cancelDetail$),
        switchMap((rawPayment) => {
          if (!isStructurallyValidAdminPayment(rawPayment) || rawPayment.id !== parsedId) {
            return of({
              kind: 'malformed' as const,
            });
          }

          const payment: PaymentDto = {
            ...rawPayment,
            transactions: Array.isArray(rawPayment.transactions) ? rawPayment.transactions : [],
            refunds: Array.isArray(rawPayment.refunds) ? rawPayment.refunds : [],
          };

          const order$ = this.fetchOrderVerification(payment);
          const refunds$ = this.fetchAdminRefundVerification(payment);

          return forkJoin({ orderVerif: order$, refundOutcome: refunds$ }).pipe(
            map(({ orderVerif, refundOutcome }) => ({
              kind: 'ok' as const,
              payment,
              orderVerif,
              refundOutcome,
            })),
          );
        }),
      )
      .subscribe({
        next: (result) => {
          if (!this.isSessionCurrent(session) || reqDetailRev !== this.detailRevision) {
            return;
          }
          if (result.kind === 'malformed') {
            this._detailPayment.set(null);
            this._refundSync.set(null);
            this._orderVerification.set(null);
            this._detailStatus.set('malformed');
            this._detailError.set('Payment service returned an invalid payment payload.');
            return;
          }
          if (result.refundOutcome.forbidden) {
            this.handleUnauthorizedSession(403);
            return;
          }
          this._detailPayment.set(result.payment);
          this._refundSync.set(result.refundOutcome.state);
          this._orderVerification.set(result.orderVerif);
          this._detailError.set(null);
          this._detailStatus.set('loaded');
          this.replacePaymentInList(result.payment);
        },
        error: (err: unknown) => {
          if (!this.isSessionCurrent(session) || reqDetailRev !== this.detailRevision) {
            return;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.handleUnauthorizedSession(err.status);
            return;
          }
          if (err instanceof ApiError && err.status === 404) {
            this._detailPayment.set(null);
            this._refundSync.set(null);
            this._orderVerification.set(null);
            this._detailStatus.set('not-found');
            this._detailError.set(err.message || `Payment #${parsedId} was not found.`);
            return;
          }
          const fallback = this._detailPayment();
          if (fallback && fallback.id === parsedId) {
            this._detailStatus.set('loaded');
            this._orderVerification.set(null);
            this._detailError.set(
              err instanceof ApiError
                ? `${err.message} (showing list snapshot)`
                : 'Unable to refresh full payment details; showing current list snapshot.',
            );
            return;
          }
          this._detailPayment.set(null);
          this._refundSync.set(null);
          this._orderVerification.set(null);
          this._detailStatus.set('error');
          this._detailError.set(
            err instanceof ApiError ? err.message : 'Unable to load payment details.',
          );
        },
      });
  }

  retryOrderVerification(): void {
    const pay = this._detailPayment();
    const session = this.captureAuthorizedSession();
    if (!pay || !session) {
      return;
    }
    this.detailRevision += 1;
    const reqDetailRev = this.detailRevision;
    this._orderVerification.set({
      status: 'loading',
      order: null,
      message: null,
      hasRefundToOrderDivergence: false,
      isInventoryDeducted: false,
      linkedOrderPaymentBadge: null,
    });
    this.fetchOrderVerification(pay)
      .pipe(takeUntil(this.cancelDetail$))
      .subscribe((verif) => {
        if (!this.isSessionCurrent(session) || reqDetailRev !== this.detailRevision) {
          return;
        }
        this._orderVerification.set(verif);
      });
  }

  /**
   * Executes a single administrator-confirmed refund with synchronous lock, eligibility guard,
   * write-ahead sessionStorage persistence, and explicit outcome reconciliation. Never auto-retries.
   */
  submitRefund(
    params: {
      readonly paymentId: number;
      readonly mode: AdminRefundMode;
      readonly amountCents: number;
      readonly reason: string;
    },
    onComplete?: (result: RefundExecutionResult) => void,
  ): void {
    const finishInvalid = (message: string) => {
      const res: RefundExecutionResult = { accepted: false, message };
      this._refundNotice.set({ kind: 'error', message });
      onComplete?.(res);
    };

    if (this._mutatingPaymentId() !== null) {
      onComplete?.({
        accepted: false,
        message: 'A refund request is already in progress. Wait for completion before retrying.',
      });
      return;
    }

    const session = this.captureAuthorizedSession();
    if (!session) {
      this.handleUnauthorizedSession();
      onComplete?.({
        accepted: false,
        outcome: 'auth-error',
        message: 'Administrator sign-in is required before issuing refunds.',
      });
      return;
    }

    const pay = this._detailPayment();
    if (!pay || pay.id !== params.paymentId) {
      finishInvalid('Inspect the target payment record before submitting a refund.');
      return;
    }

    const eligibility = this.detailRefundEligibility();
    if (!eligibility.eligible || eligibility.remainingBalanceCents === null) {
      finishInvalid(eligibility.reason ?? 'This payment is not eligible for a refund.');
      return;
    }

    const reasonCheck = validateRefundReasonInput(params.reason);
    if (!reasonCheck.ok) {
      finishInvalid(reasonCheck.message);
      return;
    }

    const targetCents =
      params.mode === 'full' ? eligibility.remainingBalanceCents : params.amountCents;
    if (
      !Number.isSafeInteger(targetCents) ||
      targetCents < 1 ||
      targetCents > eligibility.remainingBalanceCents
    ) {
      finishInvalid('Requested refund amount exceeds the verified remaining refundable balance.');
      return;
    }

    const priorRefundedCents = eligibility.refundedAmountCents ?? 0;
    const baselineRefunds = this.detailRefunds();
    const idempotencyKey = createRefundIdempotencyKey(pay.id);

    const begin = this.refundRegistry.beginRefundAttempt({
      paymentId: pay.id,
      orderId: pay.orderId,
      mode: params.mode,
      amountCents: targetCents,
      idempotencyKey,
      priorStatus: pay.status as never,
      priorRefundedCents,
      baselineRefundCount: baselineRefunds.length,
    });

    if (!begin.ok) {
      finishInvalid(begin.message);
      return;
    }

    this._mutatingPaymentId.set(pay.id);
    this._refundNotice.set(null);

    const requestAmount =
      params.mode === 'full' ? null : Number((targetCents / 100).toFixed(2));

    this.paymentApi
      .refundPayment(
        pay.id,
        {
          amount: requestAmount,
          reason: reasonCheck.trimmed,
          idempotencyKey,
        },
        idempotencyKey,
        pay.orderId,
      )
      .pipe(takeUntil(this.cancelMutations$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (!this.isSessionCurrent(session)) {
            this._mutatingPaymentId.set(null);
            return;
          }
          this._mutatingPaymentId.set(null);

          if (outcome.kind === 'auth-error') {
            this.refundRegistry.clearPayment(pay.id);
            this.handleUnauthorizedSession(outcome.httpStatus);
            onComplete?.({
              accepted: true,
              outcome: 'auth-error',
              httpStatus: outcome.httpStatus,
              message: outcome.message,
            });
            return;
          }

          if (outcome.kind === 'rejected') {
            this.refundRegistry.clearPayment(pay.id);
            this._refundNotice.set({ kind: 'error', message: outcome.message });
            if (outcome.httpStatus === 409 || outcome.httpStatus === 404) {
              this.refreshAfterMutation(pay.id);
            }
            onComplete?.({
              accepted: true,
              outcome: 'rejected',
              httpStatus: outcome.httpStatus,
              message: outcome.message,
            });
            return;
          }

          if (outcome.kind === 'ambiguous') {
            this.refundRegistry.markAmbiguous(
              pay.id,
              'Refund submission response was interrupted or unconfirmed. Click Verify Refund Status to reconcile against the server ledger before taking further action.',
            );
            this._refundNotice.set({
              kind: 'warning',
              message: outcome.message,
            });
            onComplete?.({
              accepted: true,
              outcome: 'ambiguous',
              httpStatus: outcome.httpStatus,
              message: outcome.message,
            });
            return;
          }

          const refund = outcome.refund;
          if (refund.status === 'PENDING') {
            this.refundRegistry.markAmbiguous(
              pay.id,
              `Refund ${refund.refundReference} is currently PENDING gateway confirmation.`,
            );
            const msg = `Refund ${refund.refundReference} ($${refund.amount.toFixed(2)}) is awaiting gateway confirmation.`;
            this._refundNotice.set({ kind: 'warning', message: msg });
            this.refreshAfterMutation(pay.id);
            onComplete?.({
              accepted: true,
              outcome: 'pending',
              httpStatus: outcome.httpStatus,
              message: msg,
              refund,
            });
            return;
          }

          this.refundRegistry.clearPayment(pay.id);
          if (refund.status === 'FAILED') {
            const reason = refund.failureReason ?? 'Simulated gateway rejected refund.';
            const msg = `Refund ${refund.refundReference} failed: ${reason} Original settled balance was preserved.`;
            this._refundNotice.set({ kind: 'error', message: msg });
            this.refreshAfterMutation(pay.id);
            onComplete?.({
              accepted: true,
              outcome: 'gateway-failed',
              httpStatus: outcome.httpStatus,
              message: msg,
              refund,
            });
            return;
          }

          const msg = `Refund ${refund.refundReference} for $${refund.amount.toFixed(2)} completed.`;
          this._refundNotice.set({ kind: 'success', message: msg });
          this.refreshAfterMutation(pay.id);
          onComplete?.({
            accepted: true,
            outcome: outcome.kind === 'replayed' ? 'replayed' : 'completed',
            httpStatus: outcome.httpStatus,
            message: msg,
            refund,
          });
        },
        error: (err: unknown) => {
          if (!this.isSessionCurrent(session)) {
            this._mutatingPaymentId.set(null);
            return;
          }
          this._mutatingPaymentId.set(null);
          this.refundRegistry.markAmbiguous(
            pay.id,
            'Refund request encountered an unexpected interruption. Click Verify Refund Status to reconcile against the server ledger.',
          );
          const msg =
            err instanceof ApiError
              ? err.message
              : 'Refund request could not be confirmed; verify server state before retrying.';
          this._refundNotice.set({ kind: 'warning', message: msg });
          onComplete?.({
            accepted: true,
            outcome: 'ambiguous',
            message: msg,
          });
        },
      });
  }

  /**
   * Read-only reconciliation for interrupted refund attempts: fetches live payment and refund
   * ledger state without issuing another `POST /refund`.
   */
  verifyUnresolvedRefund(paymentId: number): void {
    const session = this.captureAuthorizedSession();
    if (!session) {
      this.handleUnauthorizedSession();
      return;
    }
    const parsedId = parseStrictPaymentId(paymentId);
    if (parsedId === null) {
      return;
    }

    const unresolvedRecord = this.refundRegistry.getRecordForPayment(parsedId);
    this.detailRevision += 1;
    const reqDetailRev = this.detailRevision;
    this.cancelDetail$.next();
    this._selectedPaymentId.set(parsedId);
    this._detailError.set(null);

    this.paymentApi
      .getPaymentById(parsedId)
      .pipe(
        takeUntil(this.cancelDetail$),
        switchMap((rawPayment) => {
          if (!isStructurallyValidAdminPayment(rawPayment)) {
            return of({ ok: false as const, message: 'Payment service returned malformed payment data.' });
          }
          const normalized: PaymentDto = {
            ...rawPayment,
            transactions: Array.isArray(rawPayment.transactions) ? rawPayment.transactions : [],
            refunds: Array.isArray(rawPayment.refunds) ? rawPayment.refunds : [],
          };
          const lookup$: Observable<AdminRefundOperationLookupDto | null> = unresolvedRecord
            ? this.paymentApi
                .lookupAdminRefundOperation(parsedId, unresolvedRecord.idempotencyKey, normalized.orderId)
                .pipe(
                  catchError((lookupErr: unknown) => {
                    if (lookupErr instanceof ApiError && (lookupErr.status === 401 || lookupErr.status === 403)) {
                      throw lookupErr;
                    }
                    return of<AdminRefundOperationLookupDto | null>(null);
                  }),
                )
            : of<AdminRefundOperationLookupDto | null>(null);

          return forkJoin({
            orderVerif: this.fetchOrderVerification(normalized),
            refundOutcome: this.fetchAdminRefundVerification(normalized),
            opLookup: lookup$,
          }).pipe(
            map(({ orderVerif, refundOutcome, opLookup }) => ({
              ok: true as const,
              payment: normalized,
              orderVerif,
              refundOutcome,
              opLookup,
            })),
          );
        }),
      )
      .subscribe({
        next: (result) => {
          if (!this.isSessionCurrent(session) || reqDetailRev !== this.detailRevision) {
            return;
          }
          if (!result.ok) {
            this.refundRegistry.markVerificationFailed(parsedId, result.message);
            this._refundNotice.set({ kind: 'error', message: result.message });
            return;
          }
          if (result.refundOutcome.forbidden) {
            this.handleUnauthorizedSession(403);
            return;
          }

          this._detailPayment.set(result.payment);
          this._refundSync.set(result.refundOutcome.state);
          this._orderVerification.set(result.orderVerif);
          this._detailStatus.set('loaded');
          this.replacePaymentInList(result.payment);
          this.refreshStatsOnly();

          if (
            result.refundOutcome.state.status === 'unavailable' ||
            result.refundOutcome.state.status === 'contradictory'
          ) {
            const msg =
              result.refundOutcome.state.notice ??
              'Independent refund ledger verification could not confirm refund state yet.';
            this.refundRegistry.markVerificationFailed(parsedId, msg);
            this._refundNotice.set({ kind: 'warning', message: msg });
            return;
          }

          const reconciled = this.refundRegistry.reconcileWithServer(
            result.payment,
            result.refundOutcome.state.refunds,
            result.opLookup,
          );
          if (reconciled) {
            this._refundNotice.set({ kind: reconciled.noticeKind, message: reconciled.message });
          }
        },
        error: (err: unknown) => {
          if (!this.isSessionCurrent(session) || reqDetailRev !== this.detailRevision) {
            return;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            this.handleUnauthorizedSession(err.status);
            return;
          }
          const msg =
            err instanceof ApiError
              ? err.message
              : 'Unable to reach Payment Service for refund verification.';
          this.refundRegistry.markVerificationFailed(parsedId, msg);
          this._refundNotice.set({ kind: 'warning', message: msg });
        },
      });
  }

  dismissUnresolvedRefundNotice(paymentId: number): void {
    const rec = this.refundRegistry.getRecordForPayment(paymentId);
    if (rec && rec.verificationStatus !== 'verified-failed') {
      this._refundNotice.set({
        kind: 'warning',
        message:
          'Only definitively failed refund attempts can be dismissed. Absent, pending, or unverified operations stay locked until resolved.',
      });
      return;
    }
    this.refundRegistry.clearPayment(paymentId);
    this._refundNotice.set({
      kind: 'info',
      message: 'Failed refund attempt notice dismissed. Any retry uses a new idempotency key.',
    });
  }

  acknowledgeCorruptedRefundStorage(): void {
    this.refundRegistry.acknowledgeAndResetCorruptedStorage();
    this._refundNotice.set({
      kind: 'warning',
      message:
        'Unreadable local recovery data cleared. That does not prove earlier refunds resolved — inspect the server refund ledger before submitting a refund.',
    });
  }

  dismissRefundNotice(): void {
    this._refundNotice.set(null);
  }

  private refreshAfterMutation(paymentId: number): void {
    const query = this.lastQuery;
    if (query) {
      this.loadPaymentsAndStats(query, paymentId);
    } else {
      this.refreshStatsOnly();
      this.inspectPaymentById(paymentId);
    }
  }

  private fetchAdminRefundVerification(payment: PaymentDto): Observable<{
    readonly forbidden: boolean;
    readonly state: PaymentDetailRefundSyncState;
  }> {
    if (typeof this.paymentApi.getPaymentRefunds !== 'function') {
      return of({
        forbidden: false,
        state: reconcileAdminPaymentRefunds(payment, null, true),
      });
    }
    return this.paymentApi.getPaymentRefunds(payment.id).pipe(
      map((refunds) => ({
        forbidden: false,
        state: Array.isArray(refunds)
          ? reconcileAdminPaymentRefunds(payment, refunds, false)
          : reconcileAdminPaymentRefunds(payment, null, true),
      })),
      catchError((err: unknown) => {
        if (err instanceof ApiError && err.status === 403) {
          return of({
            forbidden: true,
            state: {
              status: 'unavailable' as const,
              refunds: [],
              refundAmountsVerified: false,
              notice: 'Authorization failed when verifying refund records.',
            },
          });
        }
        return of({
          forbidden: false,
          state: reconcileAdminPaymentRefunds(payment, null, true),
        });
      }),
    );
  }

  private fetchOrderVerification(payment: PaymentDto): Observable<AdminPaymentOrderVerification> {
    return this.orderApi.getOrderById(payment.orderId).pipe(
      map((rawOrder): AdminPaymentOrderVerification => {
        if (!isValidAdminOrderForVerification(rawOrder)) {
          return {
            status: 'unavailable',
            order: null,
            message: 'Order service returned malformed order verification details.',
            hasRefundToOrderDivergence: false,
            isInventoryDeducted: false,
            linkedOrderPaymentBadge: null,
          };
        }
        return evaluateAdminPaymentOrderLink(payment, rawOrder as OrderDto);
      }),
      catchError((err: unknown): Observable<AdminPaymentOrderVerification> => {
        if (err instanceof ApiError) {
          if (err.status === 404) {
            return of({
              status: 'not-found',
              order: null,
              message: `Associated order #${payment.orderId} was not found.`,
              hasRefundToOrderDivergence: false,
              isInventoryDeducted: false,
              linkedOrderPaymentBadge: null,
            });
          }
          if (err.status === 403 || err.status === 401) {
            return of({
              status: 'forbidden',
              order: null,
              message: 'Authorization failed when verifying the associated order.',
              hasRefundToOrderDivergence: false,
              isInventoryDeducted: false,
              linkedOrderPaymentBadge: null,
            });
          }
          return of({
            status: 'unavailable',
            order: null,
            message: err.message || 'Associated order verification is currently unavailable.',
            hasRefundToOrderDivergence: false,
            isInventoryDeducted: false,
            linkedOrderPaymentBadge: null,
          });
        }
        return of({
          status: 'unavailable',
          order: null,
          message: 'Associated order verification is currently unavailable.',
          hasRefundToOrderDivergence: false,
          isInventoryDeducted: false,
          linkedOrderPaymentBadge: null,
        });
      }),
    );
  }

  private executeListQuery(query: AdminPaymentQuery): Observable<
    | { readonly kind: 'page'; readonly page: unknown }
    | { readonly kind: 'single'; readonly payment: PaymentDto | null; readonly errorMessage?: string }
  > {
    if (query.mode === 'payment-id') {
      const id = parseStrictPaymentId(query.q);
      if (id === null) {
        return of({ kind: 'single', payment: null });
      }
      return this.paymentApi.getPaymentById(id).pipe(
        map((payment) => ({ kind: 'single' as const, payment })),
        catchError((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) {
            return of({ kind: 'single' as const, payment: null });
          }
          throw err;
        }),
      );
    }

    if (query.mode === 'order-id') {
      const orderId = parseStrictPaymentId(query.q);
      if (orderId === null) {
        return of({ kind: 'single', payment: null });
      }
      return this.paymentApi.lookupPaymentByOrderId(orderId).pipe(
        map((outcome) => {
          if (outcome.kind === 'found') {
            return { kind: 'single' as const, payment: outcome.payment };
          }
          if (outcome.kind === 'not-found') {
            return { kind: 'single' as const, payment: null };
          }
          if (outcome.kind === 'forbidden') {
            throw new ApiError({
              kind: 'FORBIDDEN',
              status: 403,
              errorCode: 'FORBIDDEN',
              message: outcome.message,
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: `/api/payments/order/${orderId}`,
              isNetworkError: false,
            });
          }
          throw new ApiError({
            kind: 'SERVER',
            status: outcome.status ?? 503,
            errorCode: 'SERVICE_UNAVAILABLE',
            message: outcome.message,
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: `/api/payments/order/${orderId}`,
            isNetworkError: outcome.status === null,
          });
        }),
      );
    }

    if (query.mode === 'customer-id') {
      const customerId = parseStrictPaymentId(query.q);
      if (customerId === null) {
        return of({ kind: 'single', payment: null });
      }
      return this.paymentApi
        .getPaymentsByCustomerId(customerId, query.page, query.size)
        .pipe(map((page) => ({ kind: 'page' as const, page })));
    }

    return this.paymentApi
      .getAllPayments(query.page, query.size, query.mode === 'status' ? query.status : null)
      .pipe(map((page) => ({ kind: 'page' as const, page })));
  }

  private applyListOutcome(
    query: AdminPaymentQuery,
    outcome:
      | { readonly kind: 'page'; readonly page: unknown }
      | { readonly kind: 'single'; readonly payment: PaymentDto | null },
    routePaymentId: string | number | null,
  ): void {
    if (outcome.kind === 'single') {
      if (outcome.payment === null) {
        this._payments.set([]);
        this._totalElements.set(0);
        this._totalPages.set(0);
        this._pageNumber.set(0);
        this._pageSize.set(query.size);
        this._isStale.set(false);
        this._lastSyncAt.set(new Date().toISOString());
        this._listStatus.set('loaded');
        return;
      }
      if (!isStructurallyValidAdminPayment(outcome.payment)) {
        this._listStatus.set('malformed');
        this._listError.set('Payment service returned malformed payment data.');
        this._payments.set([]);
        return;
      }
      const normalized: PaymentDto = {
        ...outcome.payment,
        transactions: Array.isArray(outcome.payment.transactions)
          ? outcome.payment.transactions
          : [],
        refunds: Array.isArray(outcome.payment.refunds) ? outcome.payment.refunds : [],
      };
      this._payments.set([normalized]);
      this._totalElements.set(1);
      this._totalPages.set(1);
      this._pageNumber.set(0);
      this._pageSize.set(query.size);
      this._isStale.set(false);
      this._lastSyncAt.set(new Date().toISOString());
      this._listStatus.set('loaded');
      if (routePaymentId === null) {
        this.inspectPaymentById(normalized.id);
      }
      return;
    }

    if (!validateAdminPaymentPage(outcome.page)) {
      this._payments.set([]);
      this._totalElements.set(0);
      this._totalPages.set(0);
      this._isStale.set(false);
      this._listStatus.set('malformed');
      this._listError.set('Payment service returned a malformed paginated response.');
      return;
    }

    const pageData = outcome.page as PageResponse<PaymentDto>;
    if (pageData.content.length === 0 && pageData.totalElements > 0 && pageData.totalPages > 0 && query.page >= pageData.totalPages) {
      this._outOfRangeRecoveryPage.set(Math.max(0, pageData.totalPages - 1));
      return;
    }
    if (pageData.content.length === 0 && pageData.totalElements === 0 && query.page > 0) {
      this._outOfRangeRecoveryPage.set(0);
      return;
    }

    this._payments.set(pageData.content);
    this._totalElements.set(pageData.totalElements);
    this._totalPages.set(pageData.totalPages);
    this._pageNumber.set(pageData.number);
    this._pageSize.set(pageData.size);
    this._isStale.set(false);
    this._lastSyncAt.set(new Date().toISOString());
    this._listStatus.set('loaded');
  }

  private applyListError(err: unknown): void {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      this.handleUnauthorizedSession(err.status);
      return;
    }
    const msg =
      err instanceof ApiError
        ? err.message
        : 'Unable to load payment records from Payment Service.';
    if (this._payments().length > 0 && this._lastSyncAt() !== null) {
      this._isStale.set(true);
      this._listError.set(msg);
      this._listStatus.set('loaded');
      return;
    }
    this._payments.set([]);
    this._listError.set(msg);
    this._listStatus.set('error');
  }

  private replacePaymentInList(updated: PaymentDto): void {
    const list = this._payments();
    const idx = list.findIndex((p) => p.id === updated.id);
    if (idx === -1) {
      return;
    }
    const copy = [...list];
    copy[idx] = updated;
    this._payments.set(copy);
  }

  private computeSessionMarker(): string {
    const epoch = this.authStore.sessionEpoch();
    const authenticated = this.authStore.isAuthenticated();
    const isAdmin = this.authStore.isAdmin();
    const userId = this.authStore.user()?.userId ?? 0;
    const email = this.authStore.user()?.email ?? '';
    return `${epoch}:${authenticated ? 1 : 0}:${isAdmin ? 1 : 0}:${userId}:${email}`;
  }

  private captureAuthorizedSession(): CapturedAdminSession | null {
    const user = this.authStore.user();
    if (
      !this.authStore.isAuthenticated() ||
      !this.authStore.isAdmin() ||
      !user ||
      !Number.isSafeInteger(user.userId) ||
      user.userId < 1
    ) {
      return null;
    }
    return {
      epoch: this.authStore.sessionEpoch(),
      userId: user.userId,
      email: user.email,
    };
  }

  private isSessionCurrent(session: CapturedAdminSession): boolean {
    const user = this.authStore.user();
    return (
      this.authStore.isAuthenticated() &&
      this.authStore.isAdmin() &&
      this.authStore.sessionEpoch() === session.epoch &&
      user?.userId === session.userId &&
      user?.email === session.email
    );
  }

  private isStaleListOutcome(session: CapturedAdminSession, reqListRev: number): boolean {
    return !this.isSessionCurrent(session) || reqListRev !== this.listRevision;
  }

  private cancelInFlightReads(): void {
    this.listRevision += 1;
    this.statsRevision += 1;
    this.detailRevision += 1;
    this.cancelReads$.next();
    this.cancelDetail$.next();
    this.cancelMutations$.next();
  }

  private handleUnauthorizedSession(status?: number): void {
    this.resetAllState();
    this._listStatus.set('unauthorized');
    this._statsStatus.set('unauthorized');
    this._listError.set(
      status === 403
        ? 'Administrator privileges are required to view payment management.'
        : 'Your administrator session ended. Sign in again to continue.',
    );
  }

  private resetAllState(): void {
    this.cancelInFlightReads();
    this._listStatus.set('idle');
    this._listError.set(null);
    this._payments.set([]);
    this._totalElements.set(0);
    this._totalPages.set(0);
    this._pageNumber.set(0);
    this._isStale.set(false);
    this._lastSyncAt.set(null);
    this._outOfRangeRecoveryPage.set(null);
    this._statsStatus.set('idle');
    this._stats.set(null);
    this._statsError.set(null);
    this._selectedPaymentId.set(null);
    this._detailStatus.set('idle');
    this._detailPayment.set(null);
    this._detailError.set(null);
    this._refundSync.set(null);
    this._orderVerification.set(null);
    this._mutatingPaymentId.set(null);
    this._refundNotice.set(null);
  }
}
