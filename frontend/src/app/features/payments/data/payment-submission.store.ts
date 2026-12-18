import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { firstValueFrom, forkJoin, from, of, catchError } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { toCentsHalfUp } from '../../checkout/data/checkout-pricing.utils';
import { PaymentHandoffCheckResult } from '../../checkout/data/order-submission.model';
import { OrderSubmissionStore } from '../../checkout/data/order-submission.store';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderCancellationService } from '../../orders/data/order-cancellation.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import {
  isAbandonedPreClaimPayment,
  PaymentDto,
  PaymentLookupOutcome,
  PaymentProcessOutcome,
  ProcessPaymentRequestDto,
  SupportedPaymentMethod,
} from './payment.model';
import {
  PaymentReconciliationEvent,
  PaymentReconciliationService,
} from './payment-reconciliation.service';
import {
  classifyOrderAndPaymentState,
  deriveCombinedPaymentGateState,
} from './payment-status.utils';
import {
  FrozenPaymentAttempt,
  PaymentSubmissionState,
  PaymentUnresolvedMarker,
} from './payment-submission.model';
import {
  PAYMENT_SUBMISSION_TTL_MS,
  PaymentSubmissionStorage,
} from './payment-submission.storage';

function generateCryptographicPaymentKey(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Cryptographic random key generation is unavailable in this environment.');
}

export interface CoordinatedSnapshot {
  readonly orderId: number;
  readonly handoff: PaymentHandoffCheckResult | null;
  readonly lookup: PaymentLookupOutcome | null;
}

/**
 * Controlled single payment-submission coordinator. Enforces synchronous client
 * submission mutex, fresh pre-dispatch authoritative checks, `sessionStorage`
 * idempotency recovery (`brevik.payment.submission.v1`), `202 Accepted` outbox
 * monitoring, committed-response-loss recovery, and strict session/route boundaries.
 */
@Injectable({ providedIn: 'root' })
export class PaymentSubmissionStore {
  private readonly authStore = inject(AuthStore);
  private readonly orderApi = inject(OrderApiService);
  private readonly orderSubmissionStore = inject(OrderSubmissionStore);
  private readonly cancellationService = inject(OrderCancellationService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly storage = inject(PaymentSubmissionStorage);
  private readonly reconciliation = inject(PaymentReconciliationService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _routeOrderId = signal<number | null>(null);
  private readonly _submissionState = signal<PaymentSubmissionState>('idle');
  private readonly _statusMessage = signal<string | null>(null);
  private readonly _frozenAttempt = signal<FrozenPaymentAttempt | null>(null);
  private readonly _unresolvedMarker = signal<PaymentUnresolvedMarker | null>(null);
  private readonly _pollingActive = signal<boolean>(false);
  private readonly _pollingTimedOut = signal<boolean>(false);
  private readonly _storageUnavailableAfterDispatch = signal<boolean>(false);
  private readonly _latestSnapshot = signal<CoordinatedSnapshot | null>(null);

  private dispatchMutex = false;
  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;
  private readonly autoNavigatedConfirmationOrderIds = new Set<number>();

  readonly routeOrderId = this._routeOrderId.asReadonly();
  readonly submissionState = this._submissionState.asReadonly();
  readonly statusMessage = this._statusMessage.asReadonly();
  readonly frozenAttempt = this._frozenAttempt.asReadonly();
  readonly unresolvedMarker = this._unresolvedMarker.asReadonly();
  readonly pollingActive = this._pollingActive.asReadonly();
  readonly pollingTimedOut = this._pollingTimedOut.asReadonly();
  readonly storageUnavailableAfterDispatch = this._storageUnavailableAfterDispatch.asReadonly();
  readonly latestSnapshot = this._latestSnapshot.asReadonly();

  readonly isBusy = computed(
    () =>
      this._submissionState() === 'validating' ||
      this._submissionState() === 'submitting',
  );

  readonly hasUnresolvedProtection = computed(
    () => this._frozenAttempt() !== null || this._unresolvedMarker() !== null,
  );

  readonly canResumeExactAttempt = computed(() => {
    const attempt = this._frozenAttempt();
    const state = this._submissionState();
    const snap = this._latestSnapshot();
    const order = snap?.handoff?.view?.order ?? null;
    if (!attempt || !order || snap?.orderId !== attempt.orderId) {
      return false;
    }
    if (state !== 'outcome-unconfirmed') {
      return false;
    }
    if (snap?.lookup?.kind !== 'not-found') {
      return false;
    }
    return (
      order.orderStatus === 'PENDING' &&
      order.paymentStatus === 'PENDING' &&
      order.inventoryStatus === 'RESERVED' &&
      order.paymentClaimStatus === 'NONE' &&
      order.reconciliationStatus === 'NONE'
    );
  });

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || userId === null) {
          this.handleSessionEnded();
          return;
        }
        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          const isInitial = this.lastSyncedEpoch === null && this.lastSyncedUserId === null;
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
          if (!isInitial) {
            this.handleAccountSwitchOrRelogin();
          }
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.reconciliation.stop();
      this.dispatchMutex = false;
    });
  }

  /**
   * Synchronizes route-scoped order/payment snapshots into the coordinator cleanly.
   * Restores only attempts belonging to `(currentCustomerId, orderId)`.
   */
  syncRouteSnapshot(
    orderId: number | null,
    handoff: PaymentHandoffCheckResult | null,
    lookup: PaymentLookupOutcome | null,
  ): void {
    const currentOrder = this._routeOrderId();
    if (currentOrder !== orderId) {
      this.reconciliation.stop();
      this._pollingActive.set(false);
      this._pollingTimedOut.set(false);
      this._storageUnavailableAfterDispatch.set(false);
      this._routeOrderId.set(orderId);
      if (!this.dispatchMutex) {
        this._frozenAttempt.set(null);
        this._unresolvedMarker.set(null);
        this._statusMessage.set(null);
        this._submissionState.set('idle');
      }
    }

    if (orderId === null) {
      this._latestSnapshot.set(null);
      return;
    }

    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      return;
    }

    this._latestSnapshot.set({ orderId, handoff, lookup });

    // Restore persisted attempt/marker strictly for (userId, orderId)
    const persistedAttempt =
      this._frozenAttempt()?.orderId === orderId &&
      this._frozenAttempt()?.customerId === userId
        ? this._frozenAttempt()
        : this.storage.loadAttempt(userId, orderId);

    const persistedMarker =
      this._unresolvedMarker()?.orderId === orderId &&
      this._unresolvedMarker()?.customerId === userId
        ? this._unresolvedMarker()
        : this.storage.loadUnresolvedMarker(userId, orderId);

    if (this._frozenAttempt()?.orderId !== orderId || this._frozenAttempt()?.customerId !== userId) {
      this._frozenAttempt.set(persistedAttempt);
    }
    this._unresolvedMarker.set(persistedMarker);

    if (this.dispatchMutex) {
      // Do not overwrite an in-flight local submission state while HTTP POST is running for this order.
      const gateOrder = handoff?.view?.order;
      if (gateOrder && gateOrder.id === orderId) {
        // Only hold in-flight state if dispatch belongs to this exact order.
        if (persistedAttempt?.orderId === orderId) {
          return;
        }
      }
    }

    const order = handoff?.view?.order ?? null;
    if (!handoff || !order || !lookup) {
      return;
    }

    this.reconcileLocalStateFromAuthoritative(order, handoff, lookup, userId);
  }

  clearForRouteLeave(): void {
    this.reconciliation.stop();
    this._pollingActive.set(false);
    this._pollingTimedOut.set(false);
    this._latestSnapshot.set(null);
    this._routeOrderId.set(null);
    if (!this.dispatchMutex) {
      this._statusMessage.set(null);
      this._submissionState.set('idle');
    }
  }

  /**
   * Executes one protected simulated payment submission against `POST /api/payments`.
   */
  async confirmPayment(orderId: number, selectedMethod: SupportedPaymentMethod): Promise<void> {
    if (this.dispatchMutex) {
      return;
    }
    this.dispatchMutex = true;

    const sessionUserId = this.authStore.user()?.userId ?? null;
    const sessionEpoch = this.authStore.sessionEpoch();

    try {
      if (!this.authStore.isAuthenticated() || sessionUserId === null) {
        this._submissionState.set('session-ended');
        this._statusMessage.set('Your session ended. Sign in before submitting payment.');
        return;
      }
      if (!Number.isSafeInteger(orderId) || orderId < 1) {
        this._submissionState.set('blocked');
        this._statusMessage.set('Invalid order identifier.');
        return;
      }

      if (
        this.cancellationService.isCancelling(orderId) ||
        this.cancellationService.hasUnresolvedCancellation(sessionUserId, orderId)
      ) {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'Payment is locked while a cancellation attempt for this order is active or has an unconfirmed outcome. Refresh order status before taking further action.',
        );
        return;
      }

      // Block if an unresolved attempt or marker already protects this (customerId, orderId)
      const existingAttempt =
        this._frozenAttempt()?.orderId === orderId &&
        this._frozenAttempt()?.customerId === sessionUserId
          ? this._frozenAttempt()
          : this.storage.loadAttempt(sessionUserId, orderId);
      const existingMarker = this.storage.loadUnresolvedMarker(sessionUserId, orderId);
      if (existingAttempt || existingMarker) {
        this._frozenAttempt.set(existingAttempt);
        this._unresolvedMarker.set(existingMarker);
        this._submissionState.set('outcome-unconfirmed');
        this._statusMessage.set(
          'An unresolved payment attempt already exists for this order. Checking authoritative status first.',
        );
        await this.performReadOnlyReconciliation(orderId, sessionUserId, sessionEpoch);
        return;
      }

      this._submissionState.set('validating');
      this._statusMessage.set('Verifying live order eligibility and payment status...');

      const handoff = await firstValueFrom(
        from(
          this.orderSubmissionStore.verifyPaymentHandoffEligibility(orderId, {
            startReservationPolling: false,
          }),
        ),
      );
      if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
        return;
      }

      const lookup = await firstValueFrom(this.paymentApi.lookupPaymentByOrderId(orderId));
      if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
        return;
      }

      this._latestSnapshot.set({ orderId, handoff, lookup });

      const view = handoff.view;
      if (!view || lookup.kind !== 'not-found') {
        if (view) {
          this.reconcileLocalStateFromAuthoritative(view.order, handoff, lookup, sessionUserId);
        } else {
          this._submissionState.set('blocked');
          this._statusMessage.set(
            handoff.blockingReason ?? 'Unable to verify authoritative order eligibility.',
          );
        }
        return;
      }

      const gate = deriveCombinedPaymentGateState(view, lookup, sessionUserId);
      if (
        gate.kind !== 'eligible-ready' ||
        !view.paymentEligibility.eligible ||
        view.order.paymentClaimStatus !== 'NONE' ||
        view.order.reconciliationStatus !== 'NONE'
      ) {
        this.reconcileLocalStateFromAuthoritative(view.order, handoff, lookup, sessionUserId);
        return;
      }

      const trustedAmount = view.order.finalAmount;
      if (typeof trustedAmount !== 'number' || !Number.isFinite(trustedAmount) || trustedAmount <= 0) {
        this._submissionState.set('blocked');
        this._statusMessage.set('Order payable total is invalid.');
        return;
      }

      const orderCurrency = view.order.currency?.trim().toUpperCase();
      if (orderCurrency && orderCurrency !== 'INR') {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          `Order currency (${orderCurrency}) does not match checkout currency (INR).`,
        );
        return;
      }

      let idempotencyKey: string;
      try {
        idempotencyKey = generateCryptographicPaymentKey();
      } catch {
        this._submissionState.set('blocked');
        this._statusMessage.set('Secure payment key generation is unavailable in this browser.');
        return;
      }

      const now = Date.now();
      const frozenRequest: ProcessPaymentRequestDto = {
        orderId: view.order.id,
        amount: trustedAmount,
        currency: 'INR',
        paymentMethod: selectedMethod,
      };
      const attempt: FrozenPaymentAttempt = {
        version: 1,
        customerId: sessionUserId,
        orderId: view.order.id,
        orderNumber: view.order.orderNumber,
        method: selectedMethod,
        request: frozenRequest,
        idempotencyKey,
        attemptState: 'submitting',
        createdAt: now,
        updatedAt: now,
        expiresAt: now + PAYMENT_SUBMISSION_TTL_MS,
        lastErrorCode: null,
        lastStatusMessage: null,
      };

      // Fail closed before network dispatch if browser recovery storage cannot persist safely
      // or if a cancellation request started/remains unresolved in the interim.
      if (
        this.hasSessionDrifted(sessionUserId, sessionEpoch) ||
        (this._routeOrderId() !== null && this._routeOrderId() !== orderId)
      ) {
        this._submissionState.set('blocked');
        this._statusMessage.set('Session or order route changed before payment dispatch.');
        return;
      }
      if (
        this.cancellationService.isCancelling(orderId) ||
        this.cancellationService.hasUnresolvedCancellation(sessionUserId, orderId)
      ) {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'Payment is locked while a cancellation attempt for this order is active or has an unconfirmed outcome. Refresh order status before taking further action.',
        );
        return;
      }
      if (!this.storage.saveAttempt(attempt)) {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'Unable to store safe payment recovery data in this browser session. Payment was not submitted.',
        );
        return;
      }

      if (
        this.cancellationService.isCancelling(orderId) ||
        this.cancellationService.hasUnresolvedCancellation(sessionUserId, orderId)
      ) {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'Payment is locked while a cancellation attempt for this order is active or has an unconfirmed outcome. Refresh order status before resuming payment.',
        );
        return;
      }

      await this.dispatchFrozenAttempt(attempt, view.order, sessionUserId, sessionEpoch);
    } finally {
      this.dispatchMutex = false;
    }
  }

  /**
   * Explicitly resumes ONLY a verified unclaimed local frozen attempt (`claimStatus=NONE`,
   * `/payments/order/{id}=404`) with the exact same `idempotencyKey` and frozen payload.
   */
  async resumeExactFrozenAttempt(orderId: number): Promise<void> {
    if (this.dispatchMutex) {
      return;
    }
    this.dispatchMutex = true;

    const sessionUserId = this.authStore.user()?.userId ?? null;
    const sessionEpoch = this.authStore.sessionEpoch();

    try {
      if (!this.authStore.isAuthenticated() || sessionUserId === null) {
        this._submissionState.set('session-ended');
        return;
      }

      if (
        this.cancellationService.isCancelling(orderId) ||
        this.cancellationService.hasUnresolvedCancellation(sessionUserId, orderId)
      ) {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'Payment is locked while a cancellation attempt for this order is active or has an unconfirmed outcome. Refresh order status before resuming payment.',
        );
        return;
      }

      const attempt =
        this._frozenAttempt()?.orderId === orderId &&
        this._frozenAttempt()?.customerId === sessionUserId
          ? this._frozenAttempt()
          : this.storage.loadAttempt(sessionUserId, orderId);

      if (!attempt) {
        this._submissionState.set('outcome-unconfirmed');
        this._statusMessage.set(
          'Original submission recovery details are unavailable. Refresh status without retrying payment.',
        );
        await this.performReadOnlyReconciliation(orderId, sessionUserId, sessionEpoch);
        return;
      }

      this._submissionState.set('validating');
      this._statusMessage.set('Revalidating payment claim status before resuming...');

      const handoff = await firstValueFrom(
        from(
          this.orderSubmissionStore.verifyPaymentHandoffEligibility(orderId, {
            startReservationPolling: false,
          }),
        ),
      );
      if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
        return;
      }

      const lookup = await firstValueFrom(this.paymentApi.lookupPaymentByOrderId(orderId));
      if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
        return;
      }

      this._latestSnapshot.set({ orderId, handoff, lookup });
      const view = handoff.view;
      if (!view) {
        this._submissionState.set('outcome-unconfirmed');
        this._statusMessage.set(
          handoff.blockingReason ?? 'Unable to verify order state before resuming payment.',
        );
        return;
      }

      if (lookup.kind !== 'not-found' || view.order.paymentClaimStatus !== 'NONE') {
        this.reconcileLocalStateFromAuthoritative(view.order, handoff, lookup, sessionUserId);
        return;
      }

      if (
        view.order.orderStatus !== 'PENDING' ||
        view.order.paymentStatus !== 'PENDING' ||
        view.order.inventoryStatus !== 'RESERVED' ||
        view.order.reconciliationStatus !== 'NONE' ||
        toCentsHalfUp(view.order.finalAmount) !== toCentsHalfUp(attempt.request.amount)
      ) {
        this.reconcileLocalStateFromAuthoritative(view.order, handoff, lookup, sessionUserId);
        return;
      }

      if (
        this.cancellationService.isCancelling(orderId) ||
        this.cancellationService.hasUnresolvedCancellation(sessionUserId, orderId)
      ) {
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'Payment is locked while a cancellation attempt for this order is active or has an unconfirmed outcome. Refresh order status before resuming payment.',
        );
        return;
      }

      await this.dispatchFrozenAttempt(attempt, view.order, sessionUserId, sessionEpoch);
    } finally {
      this.dispatchMutex = false;
    }
  }

  async triggerReadOnlyRefresh(orderId: number): Promise<void> {
    const userId = this.authStore.user()?.userId ?? null;
    const epoch = this.authStore.sessionEpoch();
    if (!this.authStore.isAuthenticated() || userId === null) {
      this._submissionState.set('session-ended');
      return;
    }
    await this.performReadOnlyReconciliation(orderId, userId, epoch);
  }

  hasAutoNavigatedConfirmation(orderId: number): boolean {
    return this.autoNavigatedConfirmationOrderIds.has(orderId);
  }

  markAutoNavigatedConfirmation(orderId: number): void {
    this.autoNavigatedConfirmationOrderIds.add(orderId);
  }

  private async dispatchFrozenAttempt(
    attempt: FrozenPaymentAttempt,
    authoritativeOrder: OrderDto,
    sessionUserId: number,
    sessionEpoch: number,
  ): Promise<void> {
    this._frozenAttempt.set(attempt);
    this._submissionState.set('submitting');
    this._statusMessage.set('Processing your simulated payment...');

    const outcome: PaymentProcessOutcome = await firstValueFrom(
      this.paymentApi.processPayment(attempt.request, attempt.idempotencyKey),
    );

    if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
      return;
    }

    if (outcome.kind === 'settled') {
      await this.handleCommittedPaymentResponse(
        outcome.payment,
        attempt,
        authoritativeOrder,
        sessionUserId,
        sessionEpoch,
        false,
      );
      return;
    }

    if (outcome.kind === 'sync-pending') {
      await this.handleCommittedPaymentResponse(
        outcome.payment,
        attempt,
        authoritativeOrder,
        sessionUserId,
        sessionEpoch,
        true,
      );
      return;
    }

    if (outcome.kind === 'conflict') {
      const updated: FrozenPaymentAttempt = {
        ...attempt,
        attemptState:
          outcome.errorCode === 'PAYMENT_IN_PROGRESS' || outcome.errorCode === 'PAYMENT_CLAIM_CONFLICT'
            ? 'existing-in-progress'
            : 'conflict',
        updatedAt: Date.now(),
        lastErrorCode: outcome.errorCode,
        lastStatusMessage: outcome.message,
      };
      this.persistAttemptOrFallback(updated);
      this._statusMessage.set(outcome.message);
      await this.performReadOnlyReconciliation(attempt.orderId, sessionUserId, sessionEpoch);
      return;
    }

    if (outcome.kind === 'auth-error') {
      if (outcome.httpStatus === 401) {
        this._submissionState.set('session-ended');
        this._statusMessage.set('Your session expired. Sign in again and inspect payment status before retrying.');
        this.storage.saveUnresolvedMarker({
          version: 1,
          customerId: sessionUserId,
          orderId: attempt.orderId,
          recordedAt: Date.now(),
        });
      } else {
        this._submissionState.set('blocked');
        this._statusMessage.set(outcome.message);
      }
      return;
    }

    if (outcome.kind === 'rejected') {
      // Never interpret a single PAYMENT_NOT_FOUND (or unverified 400/404) as proof of non-execution;
      // transition into read-only reconciliation while preserving the original idempotency key.
      const isConfirmedPreClaimValidationError =
        outcome.httpStatus === 400 &&
        (outcome.errorCode === 'AMOUNT_MISMATCH' ||
          outcome.errorCode === 'INVALID_PAYMENT_METHOD' ||
          outcome.errorCode === 'UNSUPPORTED_CURRENCY');

      if (isConfirmedPreClaimValidationError) {
        this.storage.clearAttempt();
        this._frozenAttempt.set(null);
        this._submissionState.set('blocked');
        this._statusMessage.set(outcome.message);
        await this.performReadOnlyReconciliation(attempt.orderId, sessionUserId, sessionEpoch);
        return;
      }

      const preserved: FrozenPaymentAttempt = {
        ...attempt,
        attemptState: 'outcome-unconfirmed',
        updatedAt: Date.now(),
        lastErrorCode: outcome.errorCode,
        lastStatusMessage: outcome.message,
      };
      this.persistAttemptOrFallback(preserved);
      this._submissionState.set('outcome-unconfirmed');
      this._statusMessage.set(
        outcome.errorCode === 'PAYMENT_NOT_FOUND'
          ? 'Payment record was not returned yet. Verify live order and payment status before retrying.'
          : outcome.message,
      );
      await this.performReadOnlyReconciliation(attempt.orderId, sessionUserId, sessionEpoch);
      return;
    }

    // unavailable / 503 / network / timeout -> preserve attempt and inspect authoritative state first
    const unconfirmed: FrozenPaymentAttempt = {
      ...attempt,
      attemptState: 'outcome-unconfirmed',
      updatedAt: Date.now(),
      lastErrorCode: outcome.errorCode,
      lastStatusMessage: outcome.message,
    };
    this.persistAttemptOrFallback(unconfirmed);
    this._submissionState.set('outcome-unconfirmed');
    this._statusMessage.set(
      'Payment response was interrupted. Verifying authoritative payment and order status before allowing further actions.',
    );
    await this.performReadOnlyReconciliation(attempt.orderId, sessionUserId, sessionEpoch);
  }

  private async handleCommittedPaymentResponse(
    payment: PaymentDto,
    attempt: FrozenPaymentAttempt,
    cachedOrder: OrderDto,
    sessionUserId: number,
    sessionEpoch: number,
    forcedSyncPending: boolean,
  ): Promise<void> {
    if (!this.matchesFrozenAttempt(payment, attempt, sessionUserId)) {
      this._submissionState.set('reconciliation-required');
      this._statusMessage.set(
        'Returned payment details do not match your submitted order total or session. Verification required.',
      );
      return;
    }

    const handoff = await firstValueFrom(
      from(
        this.orderSubmissionStore.verifyPaymentHandoffEligibility(attempt.orderId, {
          startReservationPolling: false,
        }),
      ),
    );
    if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
      return;
    }

    const fallbackOrder = handoff.view?.order
      ? handoff.view.order
      : await firstValueFrom(
          this.orderApi.getOrderById(attempt.orderId).pipe(catchError(() => of(cachedOrder))),
        );
    if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
      return;
    }

    const lookup: PaymentLookupOutcome = { kind: 'found', payment };
    const effectiveOrder = handoff.view?.order ?? fallbackOrder;
    this._latestSnapshot.set({ orderId: attempt.orderId, handoff, lookup });

    let nextState = classifyOrderAndPaymentState(effectiveOrder, payment, sessionUserId);
    if (forcedSyncPending && payment.status === 'COMPLETED' && nextState === 'payment-completed') {
      nextState = 'synchronization-pending';
    }

    this._submissionState.set(nextState);

    if (nextState === 'payment-completed') {
      this.clearAllRecoveryMarkers();
      this._statusMessage.set(`Simulated payment ${payment.paymentReference} is completed and confirmed.`);
      return;
    }

    if (nextState === 'definitive-failure') {
      if (effectiveOrder.inventoryStatus === 'RELEASED' || effectiveOrder.inventoryStatus === 'FAILED') {
        this.clearAllRecoveryMarkers();
      } else {
        this.startBoundedReconciliation(attempt.orderId, sessionUserId, sessionEpoch);
      }
      this._statusMessage.set(
        payment.failureReason ?? 'Payment failed. Reserved inventory releases back to available stock.',
      );
      return;
    }

    if (nextState === 'outcome-unknown') {
      const markerSaved = this.storage.saveUnresolvedMarker({
        version: 1,
        customerId: sessionUserId,
        orderId: attempt.orderId,
        recordedAt: Date.now(),
      });
      if (!markerSaved) {
        this._storageUnavailableAfterDispatch.set(true);
      }
      this.storage.clearAttempt();
      this._frozenAttempt.set(null);
      this._unresolvedMarker.set(this.storage.loadUnresolvedMarker(sessionUserId, attempt.orderId));
      this._statusMessage.set(
        "We couldn't confirm the outcome of your previous payment. Please check the payment status before attempting another purchase.",
      );
      return;
    }

    if (nextState === 'reconciliation-required') {
      this.clearAllRecoveryMarkers();
      this._statusMessage.set(
        'Payment completed, but inventory reconciliation is required on your order. Do not pay again.',
      );
      return;
    }

    if (nextState === 'synchronization-pending' || nextState === 'existing-in-progress') {
      this.persistAttemptOrFallback({
        ...attempt,
        attemptState: nextState === 'synchronization-pending' ? 'sync-pending' : 'existing-in-progress',
        updatedAt: Date.now(),
      });
      this._statusMessage.set(
        nextState === 'synchronization-pending'
          ? 'Payment completed. Waiting for automatic order and inventory confirmation...'
          : 'Payment processing is underway. Monitoring authoritative status...',
      );
      this.startBoundedReconciliation(attempt.orderId, sessionUserId, sessionEpoch);
    }
  }

  private async performReadOnlyReconciliation(
    orderId: number,
    sessionUserId: number,
    sessionEpoch: number,
  ): Promise<void> {
    const snap = await firstValueFrom(
      forkJoin({
        handoff: from(
          this.orderSubmissionStore.verifyPaymentHandoffEligibility(orderId, {
            startReservationPolling: false,
          }),
        ),
        lookup: this.paymentApi.lookupPaymentByOrderId(orderId),
      }).pipe(
        catchError(() =>
          of({
            handoff: {
              eligible: false,
              blockingReason: 'Unable to reach Order Service right now.',
              view: null,
              errorStatus: null,
            } as PaymentHandoffCheckResult,
            lookup: {
              kind: 'unavailable',
              message: 'Unable to check Payment Service status right now.',
              status: null,
            } as PaymentLookupOutcome,
          }),
        ),
      ),
    );

    if (this.hasSessionDrifted(sessionUserId, sessionEpoch)) {
      return;
    }

    this._latestSnapshot.set({ orderId, handoff: snap.handoff, lookup: snap.lookup });
    const order = snap.handoff.view?.order ?? null;
    if (!order) {
      this._submissionState.set('outcome-unconfirmed');
      this._statusMessage.set(
        snap.handoff.blockingReason ?? 'Order details temporarily unavailable; check status again.',
      );
      return;
    }

    this.reconcileLocalStateFromAuthoritative(order, snap.handoff, snap.lookup, sessionUserId);
  }

  private reconcileLocalStateFromAuthoritative(
    order: OrderDto,
    handoff: PaymentHandoffCheckResult,
    lookup: PaymentLookupOutcome,
    userId: number,
  ): void {
    const hasAttempt =
      this._frozenAttempt()?.orderId === order.id &&
      this._frozenAttempt()?.customerId === userId;
    const hasMarker =
      this._unresolvedMarker()?.orderId === order.id &&
      this._unresolvedMarker()?.customerId === userId;

    if (lookup.kind === 'unavailable') {
      if (hasAttempt || hasMarker) {
        this._submissionState.set('outcome-unconfirmed');
        this._statusMessage.set(
          'Unable to reach Payment Service while verifying an active payment attempt. New payments remain blocked.',
        );
      } else {
        this._submissionState.set('blocked');
        this._statusMessage.set(lookup.message);
      }
      return;
    }

    if (lookup.kind === 'forbidden') {
      this.clearAllRecoveryMarkers();
      this._submissionState.set('blocked');
      this._statusMessage.set(lookup.message);
      return;
    }

    if (lookup.kind === 'found') {
      const payment = lookup.payment;
      if (isAbandonedPreClaimPayment(payment, order)) {
        this.clearAllRecoveryMarkers();
        this._submissionState.set('blocked');
        this._statusMessage.set(
          payment.failureReason ??
            'Previous checkout attempt did not start because this order was cancelled. No charge occurred.',
        );
        return;
      }

      const derived = classifyOrderAndPaymentState(order, payment, userId);
      this._submissionState.set(derived);

      if (derived === 'payment-completed' || derived === 'reconciliation-required') {
        this.clearAllRecoveryMarkers();
        this._statusMessage.set(
          derived === 'payment-completed'
            ? `Simulated payment ${payment.paymentReference} is completed and confirmed.`
            : 'Payment succeeded, but inventory reconciliation is required on this order.',
        );
        return;
      }

      if (derived === 'definitive-failure') {
        if (order.inventoryStatus === 'RELEASED' || order.inventoryStatus === 'FAILED') {
          this.clearAllRecoveryMarkers();
        } else {
          this.startBoundedReconciliation(order.id, userId, this.authStore.sessionEpoch());
        }
        this._statusMessage.set(
          payment.failureReason ?? 'Payment failed. Reserved inventory is releasing cleanly.',
        );
        return;
      }

      if (derived === 'outcome-unknown') {
        this.storage.saveUnresolvedMarker({
          version: 1,
          customerId: userId,
          orderId: order.id,
          recordedAt: Date.now(),
        });
        this.storage.clearAttempt();
        this._frozenAttempt.set(null);
        this._unresolvedMarker.set(this.storage.loadUnresolvedMarker(userId, order.id));
        this._statusMessage.set(
          "We couldn't confirm the outcome of your previous payment. Please check the payment status before attempting another purchase.",
        );
        return;
      }

      if (derived === 'synchronization-pending' || derived === 'existing-in-progress') {
        this._statusMessage.set(
          derived === 'synchronization-pending'
            ? 'Payment completed. Waiting for automatic order and inventory confirmation...'
            : `Payment ${payment.paymentReference} is currently in progress. Monitoring authoritative status...`,
        );
        this.startBoundedReconciliation(order.id, userId, this.authStore.sessionEpoch());
        return;
      }

      this._statusMessage.set('This order is not eligible for a new payment.');
      return;
    }

    // lookup.kind === 'not-found'
    if (order.paymentClaimStatus === 'UNKNOWN') {
      this._submissionState.set('outcome-unknown');
      this._statusMessage.set(
        "We couldn't confirm the outcome of your previous payment. Please check the payment status before attempting another purchase.",
      );
      return;
    }

    if (order.paymentClaimStatus === 'ACTIVE') {
      this._submissionState.set('existing-in-progress');
      this._statusMessage.set(
        'An active payment authorization lock is currently held on this order. Monitoring status...',
      );
      this.startBoundedReconciliation(order.id, userId, this.authStore.sessionEpoch());
      return;
    }

    if (hasAttempt || hasMarker) {
      if (order.orderStatus === 'CANCELLED' || order.orderStatus === 'FAILED') {
        this.clearAllRecoveryMarkers();
        this._submissionState.set('blocked');
        this._statusMessage.set(
          'This order closed without an active payment record. Start a fresh checkout if needed.',
        );
        return;
      }
      this._submissionState.set('outcome-unconfirmed');
      this._statusMessage.set(
        hasAttempt
          ? 'No completed payment record was found yet and no claim lock is active. You may resume your protected attempt safely or check status again.'
          : 'An earlier payment attempt for this order lacks local recovery data. Refresh payment status rather than initiating a replacement payment.',
      );
      return;
    }

    const hasCancelProtection =
      this.cancellationService.isCancelling(order.id) ||
      this.cancellationService.hasUnresolvedCancellation(userId, order.id);

    if (hasCancelProtection && order.orderStatus !== 'CANCELLED') {
      this._submissionState.set('blocked');
      this._statusMessage.set(
        'Payment is locked while a cancellation attempt for this order is active or has an unconfirmed outcome. Refresh order status in Order Details first.',
      );
      return;
    }

    const gate = deriveCombinedPaymentGateState(handoff.view!, lookup, userId);
    if (gate.kind === 'eligible-ready') {
      this._submissionState.set('idle');
      this._statusMessage.set(null);
    } else {
      this._submissionState.set('blocked');
      this._statusMessage.set(gate.blockingReason ?? gate.message);
    }
  }

  private startBoundedReconciliation(orderId: number, userId: number, epoch: number): void {
    this._pollingActive.set(true);
    this._pollingTimedOut.set(false);
    this.reconciliation.startMonitoring(orderId, (event: PaymentReconciliationEvent) => {
      if (this.hasSessionDrifted(userId, epoch) || this._routeOrderId() !== orderId) {
        this.reconciliation.stop();
        this._pollingActive.set(false);
        return;
      }

      if (event.kind === 'snapshot') {
        const currentHandoff = this._latestSnapshot()?.handoff;
        const nextHandoff: PaymentHandoffCheckResult = currentHandoff?.view
          ? {
              ...currentHandoff,
              view: {
                ...currentHandoff.view,
                order: event.order,
              },
            }
          : {
              eligible: false,
              blockingReason: null,
              errorStatus: null,
              view: null,
            };

        if (nextHandoff.view) {
          this._latestSnapshot.set({
            orderId,
            handoff: nextHandoff,
            lookup: event.paymentLookup,
          });
        }

        if (event.terminal) {
          this._pollingActive.set(false);
          this.reconcileLocalStateFromAuthoritative(
            event.order,
            nextHandoff,
            event.paymentLookup,
            userId,
          );
        }
        return;
      }

      if (event.kind === 'timed-out') {
        this._pollingActive.set(false);
        this._pollingTimedOut.set(true);
        return;
      }

      if (event.kind === 'status-unavailable') {
        this._pollingActive.set(false);
        this._pollingTimedOut.set(true);
        this._statusMessage.set(event.message);
      }
    });
  }

  private persistAttemptOrFallback(attempt: FrozenPaymentAttempt): void {
    this._frozenAttempt.set(attempt);
    if (!this.storage.saveAttempt(attempt)) {
      this._storageUnavailableAfterDispatch.set(true);
      this.storage.saveUnresolvedMarker({
        version: 1,
        customerId: attempt.customerId,
        orderId: attempt.orderId,
        recordedAt: Date.now(),
      });
    }
  }

  private clearAllRecoveryMarkers(): void {
    this.storage.clearAttempt();
    this.storage.clearUnresolvedMarker();
    this._frozenAttempt.set(null);
    this._unresolvedMarker.set(null);
    this._storageUnavailableAfterDispatch.set(false);
  }

  private matchesFrozenAttempt(
    payment: PaymentDto,
    attempt: FrozenPaymentAttempt,
    expectedCustomerId: number,
  ): boolean {
    return (
      payment.customerId === expectedCustomerId &&
      payment.orderId === attempt.orderId &&
      (payment.currency ?? '').trim().toUpperCase() === attempt.request.currency &&
      toCentsHalfUp(payment.amount) === toCentsHalfUp(attempt.request.amount)
    );
  }

  private hasSessionDrifted(expectedUserId: number, expectedEpoch: number): boolean {
    return (
      !this.authStore.isAuthenticated() ||
      this.authStore.user()?.userId !== expectedUserId ||
      this.authStore.sessionEpoch() !== expectedEpoch
    );
  }

  private handleSessionEnded(): void {
    this.reconciliation.stop();
    this._pollingActive.set(false);
    this._pollingTimedOut.set(false);
    this.storage.clearForCustomerSession();
    const hadActive =
      this.dispatchMutex ||
      this._frozenAttempt() !== null ||
      this._submissionState() === 'submitting' ||
      this._submissionState() === 'synchronization-pending';
    this._frozenAttempt.set(null);
    this._unresolvedMarker.set(null);
    this._latestSnapshot.set(null);
    this._routeOrderId.set(null);
    this._submissionState.set(hadActive ? 'session-ended' : 'idle');
    this._statusMessage.set(
      hadActive ? 'Session ended cleanly. Sign in again to inspect order payment status.' : null,
    );
    this.autoNavigatedConfirmationOrderIds.clear();
    this.dispatchMutex = false;
  }

  private handleAccountSwitchOrRelogin(): void {
    this.reconciliation.stop();
    this._pollingActive.set(false);
    this._pollingTimedOut.set(false);
    this._frozenAttempt.set(null);
    this._unresolvedMarker.set(null);
    this._latestSnapshot.set(null);
    this._submissionState.set('idle');
    this._statusMessage.set(null);
    this._storageUnavailableAfterDispatch.set(false);
    this.autoNavigatedConfirmationOrderIds.clear();
    this.dispatchMutex = false;
  }
}
