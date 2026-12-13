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
import { catchError, from, map, of, Subject, switchMap } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import {
  AuthoritativeOrderView,
  PaymentHandoffCheckResult,
} from '../../checkout/data/order-submission.model';
import { OrderSubmissionStore } from '../../checkout/data/order-submission.store';
import { OrderCancellationService } from '../../orders/data/order-cancellation.service';
import { PaymentApiService } from './payment-api.service';
import {
  isSupportedPaymentMethod,
  PaymentConfirmationHandoff,
  PaymentDto,
  PaymentLookupOutcome,
  SupportedPaymentMethod,
} from './payment.model';
import {
  CombinedPaymentGateState,
  deriveCombinedPaymentGateState,
} from './payment-status.utils';
import { PaymentSubmissionStore } from './payment-submission.store';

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
 * Unified route-scoped payment coordinator for `/checkout/payment/:orderId`.
 * Combines read-only verification (`OrderSubmissionStore` + `PaymentApiService.lookupPaymentByOrderId`)
 * with controlled simulated payment execution, recovery, and bounded reconciliation via
 * `PaymentSubmissionStore` without duplicate state ownership.
 */
@Injectable()
export class PaymentStore {
  private readonly authStore = inject(AuthStore);
  private readonly submissionStore = inject(OrderSubmissionStore);
  private readonly cancellationService = inject(OrderCancellationService);
  private readonly paymentApi = inject(PaymentApiService);
  readonly paymentCoordinator = inject(PaymentSubmissionStore);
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

  readonly submissionState = this.paymentCoordinator.submissionState;
  readonly submissionMessage = this.paymentCoordinator.statusMessage;
  readonly frozenAttempt = this.paymentCoordinator.frozenAttempt;
  readonly pollingActive = this.paymentCoordinator.pollingActive;
  readonly pollingTimedOut = this.paymentCoordinator.pollingTimedOut;
  readonly canResumeExactAttempt = this.paymentCoordinator.canResumeExactAttempt;
  readonly storageUnavailableAfterDispatch = this.paymentCoordinator.storageUnavailableAfterDispatch;

  readonly orderView = computed<AuthoritativeOrderView | null>(() => {
    const id = this._orderId();
    const coordSnap = this.paymentCoordinator.latestSnapshot();
    if (id !== null && coordSnap?.orderId === id && coordSnap.handoff?.view) {
      return coordSnap.handoff.view;
    }
    return this._handoffCheck()?.view ?? null;
  });

  readonly order = computed(() => this.orderView()?.order ?? null);

  readonly existingPayment = computed<PaymentDto | null>(() => {
    const id = this._orderId();
    const coordSnap = this.paymentCoordinator.latestSnapshot();
    const lookup =
      id !== null && coordSnap?.orderId === id && coordSnap.lookup
        ? coordSnap.lookup
        : this._paymentLookup();
    return lookup?.kind === 'found' ? lookup.payment : null;
  });

  readonly gateState = computed<CombinedPaymentGateState | null>(() => {
    const id = this._orderId();
    const view = this.orderView();
    const coordSnap = this.paymentCoordinator.latestSnapshot();
    const lookup =
      id !== null && coordSnap?.orderId === id && coordSnap.lookup
        ? coordSnap.lookup
        : this._paymentLookup();
    if (!view || !lookup) {
      return null;
    }
    const userId = this.authStore.user()?.userId ?? null;
    const baseGate = deriveCombinedPaymentGateState(view, lookup, userId);
    const hasCancelProtection =
      id !== null &&
      view.order.orderStatus !== 'CANCELLED' &&
      (this.cancellationService.isCancelling(id) ||
        (userId !== null && this.cancellationService.hasUnresolvedCancellation(userId, id)));

    if (
      hasCancelProtection &&
      (baseGate.kind === 'eligible-ready' || baseGate.kind === 'requires-order-review')
    ) {
      return {
        kind: 'order-ineligible',
        headline: 'Payment Locked Pending Cancellation Check',
        message:
          'A cancellation attempt for this order is currently active or awaiting confirmation. Verify order status in Order Details before initiating payment.',
        canInitiateInFuturePhase: false,
        blockingReason: 'Cancellation attempt is active or unconfirmed.',
      };
    }
    return baseGate;
  });

  readonly methodSelectionLocked = computed(() => {
    const id = this._orderId();
    const userId = this.authStore.user()?.userId ?? null;
    if (
      id !== null &&
      (this.cancellationService.isCancelling(id) ||
        (userId !== null && this.cancellationService.hasUnresolvedCancellation(userId, id)))
    ) {
      return true;
    }
    if (this.gateState()?.kind !== 'eligible-ready') {
      return true;
    }
    if (this.paymentCoordinator.hasUnresolvedProtection()) {
      return true;
    }
    const state = this.submissionState();
    return state !== 'idle';
  });

  readonly canSelectMethod = computed(() => !this.methodSelectionLocked());

  readonly canSubmitPayment = computed(() => {
    const id = this._orderId();
    const userId = this.authStore.user()?.userId ?? null;
    const cancelBlocked =
      id !== null &&
      (this.cancellationService.isCancelling(id) ||
        (userId !== null && this.cancellationService.hasUnresolvedCancellation(userId, id)));

    return (
      !cancelBlocked &&
      this._loadState() === 'loaded' &&
      this.gateState()?.kind === 'eligible-ready' &&
      this.submissionState() === 'idle' &&
      !this.paymentCoordinator.hasUnresolvedProtection()
    );
  });

  /**
   * Typed handoff contract prepared exclusively for Phase 9.9.3 confirmation route activation.
   */
  readonly confirmationHandoff = computed<PaymentConfirmationHandoff | null>(() => {
    const order = this.order();
    const payment = this.existingPayment();
    if (!order || !payment || this.submissionState() !== 'payment-completed') {
      return null;
    }
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      paymentReference: payment.paymentReference,
      routeCommands: ['/orders', order.id, 'confirmation'],
    };
  });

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

        this.paymentCoordinator.syncRouteSnapshot(res.request.orderId, handoff, res.lookup);
        const restored = this.paymentCoordinator.frozenAttempt();
        if (restored && restored.orderId === res.request.orderId) {
          this._selectedMethod.set(restored.method);
        }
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
      this.paymentCoordinator.clearForRouteLeave();
    });
  }

  loadOrderForPayment(rawOrderId: string | number | null | undefined): void {
    const parsed = this.parseStrictOrderId(rawOrderId);
    this.revision += 1;

    this._handoffCheck.set(null);
    this._paymentLookup.set(null);
    this._errorStatus.set(null);
    this._errorMessage.set(null);
    this._selectedMethod.set('CARD');

    if (parsed === null) {
      this._orderId.set(null);
      this._loadState.set('invalid-id');
      this.paymentCoordinator.syncRouteSnapshot(null, null, null);
      return;
    }

    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      this._orderId.set(parsed);
      this._loadState.set('error');
      this._errorStatus.set(401);
      this._errorMessage.set('Sign in with your customer account to view payment options.');
      this.paymentCoordinator.syncRouteSnapshot(null, null, null);
      return;
    }

    this._orderId.set(parsed);
    this._loadState.set('loading');
    this.paymentCoordinator.syncRouteSnapshot(parsed, null, null);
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
    if (this.paymentCoordinator.isBusy()) {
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
    if (this.methodSelectionLocked() || !isSupportedPaymentMethod(method)) {
      return false;
    }
    this._selectedMethod.set(method);
    return true;
  }

  submitSimulatedPayment(): Promise<void> {
    const id = this._orderId();
    if (id === null || !this.canSubmitPayment()) {
      return Promise.resolve();
    }
    return this.paymentCoordinator.confirmPayment(id, this._selectedMethod());
  }

  resumeProtectedAttempt(): Promise<void> {
    const id = this._orderId();
    if (id === null || !this.canResumeExactAttempt()) {
      return Promise.resolve();
    }
    return this.paymentCoordinator.resumeExactFrozenAttempt(id);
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
    this.paymentCoordinator.clearForRouteLeave();
  }
}
