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
import { from, of, Subject, switchMap, map, catchError } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { OrderSubmissionStore } from '../../checkout/data/order-submission.store';
import {
  AuthoritativeOrderView,
  PaymentHandoffCheckResult,
} from '../../checkout/data/order-submission.model';
import { PaymentApiService } from './payment-api.service';
import {
  isSupportedPaymentMethod,
  PaymentDto,
  PaymentLookupOutcome,
  SupportedPaymentMethod,
} from './payment.model';
import {
  CombinedPaymentGateState,
  deriveCombinedPaymentGateState,
} from './payment-status.utils';

interface PaymentLoadRequest {
  readonly orderId: number;
  readonly revision: number;
  readonly epoch: number;
  readonly userId: number;
}

interface PaymentLoadResult {
  readonly request: PaymentLoadRequest;
  readonly handoff: PaymentHandoffCheckResult | null;
  readonly lookup: PaymentLookupOutcome | null;
}

export type PaymentStoreLoadState = 'idle' | 'loading' | 'loaded' | 'invalid-id' | 'error';

/**
 * Route-scoped state coordinator for `/checkout/payment/:orderId` (Phase 9.9.1 read-only).
 * Independently verifies the authoritative order via `OrderSubmissionStore.verifyPaymentHandoffEligibility`
 * and checks existing payment state via `PaymentApiService.lookupPaymentByOrderId`.
 * Cancels superseded route requests cleanly, clears state on logout/user switch, and never
 * writes to `POST /api/payments` or persists payment credentials in browser storage.
 */
@Injectable()
export class PaymentStore {
  private readonly authStore = inject(AuthStore);
  private readonly submissionStore = inject(OrderSubmissionStore);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly loadRequests$ = new Subject<PaymentLoadRequest>();

  private readonly _orderId = signal<number | null>(null);
  private readonly _loadState = signal<PaymentStoreLoadState>('idle');
  private readonly _errorStatus = signal<number | null>(null);
  private readonly _errorMessage = signal<string | null>(null);
  private readonly _handoffCheck = signal<PaymentHandoffCheckResult | null>(null);
  private readonly _paymentLookup = signal<PaymentLookupOutcome | null>(null);
  private readonly _selectedMethod = signal<SupportedPaymentMethod>('CARD');

  private revision = 0;
  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;

  readonly orderId = this._orderId.asReadonly();
  readonly loadState = this._loadState.asReadonly();
  readonly errorStatus = this._errorStatus.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();
  readonly handoffCheck = this._handoffCheck.asReadonly();
  readonly paymentLookup = this._paymentLookup.asReadonly();
  readonly selectedMethod = this._selectedMethod.asReadonly();

  readonly orderView = computed<AuthoritativeOrderView | null>(
    () => this._handoffCheck()?.view ?? null,
  );
  readonly order = computed(() => this.orderView()?.order ?? null);
  readonly existingPayment = computed<PaymentDto | null>(() => {
    const lookup = this._paymentLookup();
    return lookup?.kind === 'found' ? lookup.payment : null;
  });

  readonly gateState = computed<CombinedPaymentGateState | null>(() => {
    const view = this.orderView();
    const lookup = this._paymentLookup();
    if (!view || !lookup) {
      return null;
    }
    const userId = this.authStore.user()?.userId ?? null;
    return deriveCombinedPaymentGateState(view, lookup, userId);
  });

  readonly canSelectMethod = computed(() => this.gateState()?.kind === 'eligible-ready');

  constructor() {
    this.loadRequests$
      .pipe(
        switchMap((req) =>
          from(
            this.submissionStore.verifyPaymentHandoffEligibility(req.orderId, {
              startReservationPolling: false,
            }),
          ).pipe(
            switchMap((handoff) => {
              if (this.isStaleRequest(req)) {
                return of<PaymentLoadResult>({ request: req, handoff: null, lookup: null });
              }
              if (!handoff.view) {
                return of<PaymentLoadResult>({ request: req, handoff, lookup: null });
              }
              return this.paymentApi.lookupPaymentByOrderId(req.orderId).pipe(
                map((lookup): PaymentLoadResult => ({
                  request: req,
                  handoff,
                  lookup,
                })),
              );
            }),
            catchError(() =>
              of<PaymentLoadResult>({
                request: req,
                handoff: {
                  eligible: false,
                  blockingReason: 'Unable to load payment verification details right now.',
                  view: null,
                  errorStatus: null,
                },
                lookup: null,
              }),
            ),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((res) => {
        if (this.isStaleRequest(res.request)) {
          return;
        }
        const handoff = res.handoff;
        if (!handoff || !handoff.view) {
          this._handoffCheck.set(null);
          this._paymentLookup.set(null);
          this._loadState.set('error');
          this._errorStatus.set(handoff?.errorStatus ?? null);
          this._errorMessage.set(
            handoff?.blockingReason ?? 'Unable to load authoritative order details.',
          );
          return;
        }

        this._handoffCheck.set(handoff);
        this._paymentLookup.set(res.lookup);
        this._errorStatus.set(null);
        this._errorMessage.set(null);
        this._loadState.set('loaded');
      });

    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || userId === null) {
          this.resetForSessionBoundary();
          return;
        }
        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          const isInitial = this.lastSyncedEpoch === null && this.lastSyncedUserId === null;
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
          if (!isInitial) {
            this.resetForSessionBoundary();
            this.lastSyncedEpoch = epoch;
            this.lastSyncedUserId = userId;
          }
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.revision += 1;
      this.loadRequests$.complete();
    });
  }

  loadOrderForPayment(rawOrderId: string | number | null | undefined): void {
    const parsed = this.parseStrictOrderId(rawOrderId);
    this.revision += 1;

    // Immediately clear prior order/payment presentation cleanly on any route ID change.
    this._handoffCheck.set(null);
    this._paymentLookup.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._selectedMethod.set('CARD');

    if (parsed === null) {
      this._orderId.set(null);
      this._loadState.set('invalid-id');
      return;
    }

    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      this._orderId.set(parsed);
      this._loadState.set('error');
      this._errorStatus.set(401);
      this._errorMessage.set('Sign in with your customer account to view payment options.');
      return;
    }

    this._orderId.set(parsed);
    this._loadState.set('loading');
    this.loadRequests$.next({
      orderId: parsed,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
    });
  }

  refresh(): void {
    const id = this._orderId();
    if (id === null || this._loadState() === 'loading') {
      return;
    }
    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      this.resetForSessionBoundary();
      return;
    }
    this.revision += 1;
    this._loadState.set('loading');
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this.loadRequests$.next({
      orderId: id,
      revision: this.revision,
      epoch: this.authStore.sessionEpoch(),
      userId,
    });
  }

  selectPaymentMethod(method: string): boolean {
    if (!isSupportedPaymentMethod(method)) {
      return false;
    }
    this._selectedMethod.set(method);
    return true;
  }

  private parseStrictOrderId(raw: string | number | null | undefined): number | null {
    if (typeof raw === 'number') {
      return Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
    }
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
  }

  private isStaleRequest(req: PaymentLoadRequest): boolean {
    return (
      req.revision !== this.revision ||
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== req.epoch ||
      this.authStore.user()?.userId !== req.userId
    );
  }

  private resetForSessionBoundary(): void {
    this.revision += 1;
    this._orderId.set(null);
    this._loadState.set('idle');
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._handoffCheck.set(null);
    this._paymentLookup.set(null);
    this._selectedMethod.set('CARD');
  }
}
