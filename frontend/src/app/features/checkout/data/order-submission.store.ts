import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom, from, map, mergeMap, toArray } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CartApiService } from '../../cart/data/cart-api.service';
import { CartItemDto } from '../../cart/data/cart.model';
import { CartStore } from '../../cart/data/cart.store';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { OrderApiService } from '../../orders/data/order-api.service';
import {
  CreateOrderRequestDto,
  isKnownOrderInventoryStatus,
  isKnownOrderPaymentStatus,
  isKnownOrderStatus,
  OrderDto,
} from '../../orders/data/order.model';
import {
  buildReviewedLineSnapshots,
  buildReviewedTotalsSnapshot,
  compareReviewedVsAuthoritativeOrder,
  evaluatePaymentEligibility,
  isSelfCancelEligible,
  ReviewedOrderLineSnapshot,
} from '../../orders/data/order-status.utils';
import { CheckoutDraftStorage } from './checkout-draft.storage';
import { toCentsHalfUp } from './checkout-pricing.utils';
import {
  CheckoutLineItem,
  CheckoutOrderSubmissionIntent,
  CheckoutPricingEstimate,
} from './checkout.model';
import {
  AuthoritativeOrderView,
  FrozenOrderSubmissionAttempt,
  OrderSubmissionState,
} from './order-submission.model';
import { OrderSubmissionStorage } from './order-submission.storage';
import { ReservationMonitorService, ReservationPollEvent } from './reservation-monitor.service';

interface SessionSnapshot {
  readonly epoch: number;
  readonly userId: number;
}

const DEFINITE_PRE_PERSIST_REJECTION_CODES = new Set([
  'EMPTY_CART',
  'PRODUCT_INACTIVE',
  'INSUFFICIENT_INVENTORY',
  'PRODUCT_NOT_FOUND',
  'INVENTORY_NOT_FOUND',
  'QUANTITY_LIMIT_EXCEEDED',
  'INVALID_QUANTITY',
  'INVALID_IDEMPOTENCY_KEY',
  'CONFLICTING_IDEMPOTENCY_KEY',
  'VALIDATION_ERROR',
  'MALFORMED_REQUEST',
]);

function generateCryptographicIdempotencyKey(): string {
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
  throw new Error('Cryptographic random UUID generation is unavailable in this environment.');
}

function consolidateCartItemsForCompare(
  items: readonly CartItemDto[],
): readonly { readonly productId: number; readonly quantity: number; readonly unitPriceCents: number }[] {
  const mapById = new Map<number, { quantity: number; unitPriceCents: number }>();
  for (const item of items) {
    const unitPriceCents = toCentsHalfUp(item.unitPrice) ?? 0;
    const existing = mapById.get(item.productId);
    mapById.set(item.productId, {
      quantity: (existing?.quantity ?? 0) + item.quantity,
      unitPriceCents,
    });
  }
  return Array.from(mapById.entries())
    .sort(([a], [b]) => a - b)
    .map(([productId, data]) => ({
      productId,
      quantity: data.quantity,
      unitPriceCents: data.unitPriceCents,
    }));
}

function areReviewedAndCartLinesEqual(
  reviewed: readonly ReviewedOrderLineSnapshot[],
  cartItems: readonly CartItemDto[],
): boolean {
  const consolidatedCart = consolidateCartItemsForCompare(cartItems);
  const consolidatedReviewed = [...reviewed].sort((a, b) => a.productId - b.productId);
  if (consolidatedCart.length !== consolidatedReviewed.length) {
    return false;
  }
  for (let i = 0; i < consolidatedReviewed.length; i += 1) {
    const r = consolidatedReviewed[i];
    const c = consolidatedCart[i];
    if (
      r.productId !== c.productId ||
      r.quantity !== c.quantity ||
      r.unitPriceCents !== c.unitPriceCents
    ) {
      return false;
    }
  }
  return true;
}

function isUncertainTransportOrServerError(err: unknown): boolean {
  if (!(err instanceof ApiError)) {
    return true;
  }
  if (err.isNetworkError || err.status === 0) {
    return true;
  }
  if (err.status === 401 || err.status === 403 || err.status === 400 || err.status === 404 || err.status === 422) {
    return false;
  }
  if (err.status === 409) {
    return false;
  }
  return err.status >= 500 || err.kind === 'NETWORK' || err.kind === 'GATEWAY' || err.kind === 'SERVER';
}

function mapOrderToSubmissionState(
  order: OrderDto,
  eligibleForPayment: boolean,
  statusUnavailable = false,
): OrderSubmissionState {
  if (order.orderStatus === 'CANCELLED') {
    return 'cancelled';
  }
  if (order.orderStatus === 'FAILED' || order.inventoryStatus === 'FAILED') {
    return 'reservation-failed';
  }
  if (eligibleForPayment) {
    return 'payment-ready';
  }
  if (statusUnavailable) {
    return 'reservation-status-unavailable';
  }
  if (order.inventoryStatus === 'RESERVED') {
    return 'reservation-confirmed';
  }
  if (order.inventoryStatus === 'PARTIALLY_RESERVED') {
    return 'reservation-partial';
  }
  if (order.inventoryStatus === 'PENDING') {
    return 'reservation-pending';
  }
  return 'order-created';
}

export interface PlaceOrderOutcome {
  readonly ok: boolean;
  readonly reason:
    | 'created'
    | 'precheck-drift'
    | 'rejected'
    | 'conflict'
    | 'outcome-unknown'
    | 'locked'
    | 'auth-required';
  readonly message: string | null;
  readonly orderId?: number;
}

/**
 * Canonical Phase 9.8.3 transaction coordinator shared safely across `/checkout`
 * and `/checkout/order/:orderId`. Handles synchronous submission locking, final
 * pre-submit revalidation, immutable idempotency attempts, uncertain recovery,
 * bounded reservation polling, and verified unpaid order cancellation.
 */
@Injectable({ providedIn: 'root' })
export class OrderSubmissionStore {
  private readonly authStore = inject(AuthStore);
  private readonly cartStore = inject(CartStore);
  private readonly cartApi = inject(CartApiService);
  private readonly catalogApi = inject(CatalogApiService);
  private readonly inventoryApi = inject(InventoryApiService);
  private readonly orderApi = inject(OrderApiService);
  private readonly submissionStorage = inject(OrderSubmissionStorage);
  private readonly draftStorage = inject(CheckoutDraftStorage);
  private readonly monitor = inject(ReservationMonitorService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _submissionState = signal<OrderSubmissionState>('idle');
  private readonly _statusMessage = signal<string | null>(null);
  private readonly _precheckNeedsReview = signal(false);
  private readonly _frozenAttempt = signal<FrozenOrderSubmissionAttempt | null>(null);
  private readonly _orderView = signal<AuthoritativeOrderView | null>(null);
  private readonly _orderLoadState = signal<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  private readonly _orderLoadError = signal<string | null>(null);
  private readonly _orderLoadStatus = signal<number | null>(null);
  private readonly _isCancelling = signal(false);
  private readonly _recentOrders = signal<readonly OrderDto[] | null>(null);
  private readonly _recentOrdersLoading = signal(false);

  private dispatchLock = false;
  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;
  private activeReviewOrderId: number | null = null;

  readonly submissionState = this._submissionState.asReadonly();
  readonly statusMessage = this._statusMessage.asReadonly();
  readonly precheckNeedsReview = this._precheckNeedsReview.asReadonly();
  readonly frozenAttempt = this._frozenAttempt.asReadonly();
  readonly orderView = this._orderView.asReadonly();
  readonly orderLoadState = this._orderLoadState.asReadonly();
  readonly orderLoadError = this._orderLoadError.asReadonly();
  readonly orderLoadStatus = this._orderLoadStatus.asReadonly();
  readonly isCancelling = this._isCancelling.asReadonly();
  readonly recentOrders = this._recentOrders.asReadonly();
  readonly recentOrdersLoading = this._recentOrdersLoading.asReadonly();

  readonly isBusy = computed(() => {
    const state = this._submissionState();
    return (
      state === 'validating' ||
      state === 'submitting' ||
      state === 'recovering' ||
      this._isCancelling()
    );
  });

  readonly hasUnresolvedAttempt = computed(() => {
    const attempt = this._frozenAttempt();
    if (!attempt) {
      return false;
    }
    return (
      attempt.attemptState === 'submitting' ||
      attempt.attemptState === 'outcome-unknown' ||
      attempt.attemptState === 'conflict'
    );
  });

  readonly isIdempotencyConflict = computed(
    () => this._frozenAttempt()?.attemptState === 'conflict',
  );

  readonly canSelfCancelOrder = computed(() => {
    const view = this._orderView();
    const userId = this.authStore.user()?.userId ?? null;
    return view ? isSelfCancelEligible(view.order, userId) : false;
  });

  constructor() {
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
          } else {
            this.restoreSavedAttemptIfValid(userId);
          }
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.monitor.stop();
    });
  }

  restoreSavedAttemptForActiveCheckout(): void {
    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      return;
    }
    if (this._frozenAttempt() !== null) {
      return;
    }
    this.restoreSavedAttemptIfValid(userId);
  }

  async placeOrder(
    submissionIntent: CheckoutOrderSubmissionIntent,
    reviewedLines: readonly CheckoutLineItem[],
    reviewedEstimate: CheckoutPricingEstimate,
  ): Promise<PlaceOrderOutcome> {
    if (this.dispatchLock || this.isBusy()) {
      return {
        ok: false,
        reason: 'locked',
        message: 'Order submission is already in progress.',
      };
    }

    const session = this.captureSession();
    if (!session) {
      return {
        ok: false,
        reason: 'auth-required',
        message: 'Sign in again before placing your order.',
      };
    }

    if (this.hasUnresolvedAttempt()) {
      return {
        ok: false,
        reason: 'outcome-unknown',
        message:
          'A previous order submission requires recovery before placing a new order.',
      };
    }

    if (reviewedLines.length === 0) {
      return {
        ok: false,
        reason: 'rejected',
        message: 'No valid checkout items are available to submit.',
      };
    }

    // Immediate synchronous lock prior to async prevalidation or network writes.
    this.dispatchLock = true;
    this._precheckNeedsReview.set(false);
    this._statusMessage.set('Validating final prices, bag contents, and stock...');
    this._submissionState.set('validating');

    if (submissionIntent.mode === 'cart') {
      this.cartStore.setCheckoutLocked(true);
    }

    try {
      const reviewedSnapshots = buildReviewedLineSnapshots(reviewedLines);
      const reviewedEstimateCents = buildReviewedTotalsSnapshot(reviewedEstimate);

      const precheckFailure = await this.runFinalRevalidation(
        session,
        submissionIntent.mode,
        reviewedSnapshots,
      );
      if (this.isStaleSession(session)) {
        this.unlockOnAbort();
        return { ok: false, reason: 'auth-required', message: 'Session changed.' };
      }

      if (precheckFailure !== null) {
        this.dispatchLock = false;
        this.cartStore.setCheckoutLocked(false);
        this._submissionState.set('rejected');
        this._precheckNeedsReview.set(true);
        this._statusMessage.set(precheckFailure);
        if (submissionIntent.mode === 'cart') {
          this.cartStore.refresh();
        }
        return { ok: false, reason: 'precheck-drift', message: precheckFailure };
      }

      const payload: CreateOrderRequestDto =
        submissionIntent.mode === 'buyNow'
          ? {
              shippingAddress: submissionIntent.shippingAddress.trim(),
              items: submissionIntent.items.map((i) => ({
                productId: i.productId,
                quantity: i.quantity,
              })),
            }
          : {
              shippingAddress: submissionIntent.shippingAddress.trim(),
            };

      const now = Date.now();
      const attempt: FrozenOrderSubmissionAttempt = {
        version: 1,
        customerId: session.userId,
        sourceMode: submissionIntent.mode,
        idempotencyKey: generateCryptographicIdempotencyKey(),
        requestPayload: payload,
        reviewedLines: reviewedSnapshots,
        reviewedEstimateCents,
        createdAt: now,
        expiresAt: this.submissionStorage.computeExpirationTimestamp(now),
        attemptState: 'submitting',
        orderId: null,
        orderNumber: null,
        failureMessage: null,
      };

      this._frozenAttempt.set(attempt);
      this.submissionStorage.saveAttempt(attempt, now);
      this._submissionState.set('submitting');
      this._statusMessage.set('Placing your order securely...');

      return await this.executeOrderCreateRequest(session, attempt);
    } catch (err: unknown) {
      if (this.isStaleSession(session)) {
        this.unlockOnAbort();
        return { ok: false, reason: 'auth-required', message: 'Session changed.' };
      }
      this.dispatchLock = false;
      this.cartStore.setCheckoutLocked(false);
      const message =
        err instanceof ApiError
          ? err.message
          : 'Unable to submit your order right now. Please review and try again.';
      this._submissionState.set('rejected');
      this._statusMessage.set(message);
      return { ok: false, reason: 'rejected', message };
    }
  }

  async retryUnresolvedAttempt(): Promise<PlaceOrderOutcome> {
    if (this.dispatchLock || this.isBusy()) {
      return {
        ok: false,
        reason: 'locked',
        message: 'Recovery is already in progress.',
      };
    }

    const session = this.captureSession();
    const attempt = this._frozenAttempt();
    if (!session || !attempt || attempt.customerId !== session.userId) {
      return {
        ok: false,
        reason: 'auth-required',
        message: 'Sign in with the originating customer account to recover.',
      };
    }

    if (attempt.attemptState === 'conflict') {
      return {
        ok: false,
        reason: 'conflict',
        message:
          'Idempotency key conflict detected for this attempt. Discard the attempt after checking recent orders before retrying.',
      };
    }

    this.dispatchLock = true;
    this._submissionState.set('recovering');
    this._statusMessage.set('Checking and replaying your frozen order submission...');
    if (attempt.sourceMode === 'cart') {
      this.cartStore.setCheckoutLocked(true);
    }

    const updatedAttempt: FrozenOrderSubmissionAttempt = {
      ...attempt,
      attemptState: 'submitting',
      expiresAt: this.submissionStorage.computeExpirationTimestamp(),
      failureMessage: null,
    };
    this._frozenAttempt.set(updatedAttempt);
    this.submissionStorage.saveAttempt(updatedAttempt);

    return this.executeOrderCreateRequest(session, updatedAttempt);
  }

  lookupRecentOrdersForRecovery(): void {
    const session = this.captureSession();
    if (!session || this._recentOrdersLoading()) {
      return;
    }

    this._recentOrdersLoading.set(true);
    this.orderApi.getMyOrders(0, 5).subscribe({
      next: (page) => {
        if (this.isStaleSession(session)) {
          return;
        }
        this._recentOrdersLoading.set(false);
        this._recentOrders.set(page.content);
      },
      error: () => {
        if (this.isStaleSession(session)) {
          return;
        }
        this._recentOrdersLoading.set(false);
      },
    });
  }

  discardUnresolvedAttempt(): void {
    this._frozenAttempt.set(null);
    this._recentOrders.set(null);
    this._statusMessage.set(null);
    this._submissionState.set('idle');
    this.submissionStorage.clear();
    this.cartStore.setCheckoutLocked(false);
  }

  loadOrderForReview(orderId: number): void {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      this.monitor.stop();
      this._orderView.set(null);
      this._orderLoadState.set('error');
      this._orderLoadStatus.set(400);
      this._orderLoadError.set('Invalid order identifier.');
      return;
    }

    const session = this.captureSession();
    if (!session) {
      return;
    }

    this.monitor.stop();
    this.activeReviewOrderId = orderId;
    if (this._frozenAttempt() === null) {
      this.restoreSavedAttemptIfValid(session.userId);
    }

    const currentView = this._orderView();
    if (currentView && currentView.order.id === orderId) {
      this._orderLoadState.set('loaded');
      this._orderLoadError.set(null);
      this._orderLoadStatus.set(null);
      this.syncReservationMonitoringIfNeeded(currentView.order, session);
      return;
    }

    this._orderLoadState.set('loading');
    this._orderLoadError.set(null);
    this._orderLoadStatus.set(null);

    this.orderApi.getOrderById(orderId).subscribe({
      next: (order) => {
        if (this.isStaleSession(session) || this.activeReviewOrderId !== orderId) {
          return;
        }
        if (order.customerId !== session.userId) {
          this._orderView.set(null);
          this._orderLoadState.set('error');
          this._orderLoadStatus.set(403);
          this._orderLoadError.set('You do not have permission to view this order.');
          return;
        }
        this.applyAuthoritativeOrder(order, session);
        this._orderLoadState.set('loaded');
        this.syncReservationMonitoringIfNeeded(order, session);
      },
      error: (err: unknown) => {
        if (this.isStaleSession(session) || this.activeReviewOrderId !== orderId) {
          return;
        }
        this._orderView.set(null);
        this._orderLoadState.set('error');
        if (err instanceof ApiError) {
          this._orderLoadStatus.set(err.status);
          this._orderLoadError.set(err.message);
        } else {
          this._orderLoadStatus.set(null);
          this._orderLoadError.set('Unable to load order details right now.');
        }
      },
    });
  }

  refreshOrderStatus(orderId: number): void {
    const session = this.captureSession();
    if (!session || !Number.isSafeInteger(orderId) || orderId < 1) {
      return;
    }

    this.orderApi.getOrderById(orderId).subscribe({
      next: (order) => {
        if (this.isStaleSession(session) || this.activeReviewOrderId !== orderId) {
          return;
        }
        if (order.customerId !== session.userId) {
          return;
        }
        this.applyAuthoritativeOrder(order, session);
        this._orderLoadState.set('loaded');
        this.syncReservationMonitoringIfNeeded(order, session);
      },
      error: (err: unknown) => {
        if (this.isStaleSession(session) || this.activeReviewOrderId !== orderId) {
          return;
        }
        const message =
          err instanceof ApiError
            ? err.message
            : 'Unable to refresh reservation status right now. Retry checking status below.';
        const current = this._orderView();
        if (current && current.order.id === orderId) {
          this._orderView.set({
            ...current,
            pollingOutcome: 'status-unavailable',
            reservationStatusMessage: message,
          });
          this._submissionState.set('reservation-status-unavailable');
        }
      },
    });
  }

  acknowledgeOrderAmountChange(): void {
    const session = this.captureSession();
    const view = this._orderView();
    if (!session || !view) {
      return;
    }
    const eligibility = evaluatePaymentEligibility(view.order, session.userId, {
      hasItemDiscrepancy: view.comparison?.hasItemDiscrepancy,
      hasAmountChanged: view.comparison?.hasAmountChanged,
      amountChangeAcknowledged: true,
    });
    this._orderView.set({
      ...view,
      amountChangeAcknowledged: true,
      paymentEligibility: eligibility,
    });
    this._submissionState.set(
      mapOrderToSubmissionState(
        view.order,
        eligibility.eligible,
        view.pollingOutcome === 'status-unavailable',
      ),
    );
  }

  async cancelUnpaidOrder(orderId: number): Promise<boolean> {
    const session = this.captureSession();
    const currentView = this._orderView();
    if (
      !session ||
      !currentView ||
      currentView.order.id !== orderId ||
      this._isCancelling() ||
      !isSelfCancelEligible(currentView.order, session.userId)
    ) {
      return false;
    }

    this._isCancelling.set(true);
    this.monitor.stop();

    try {
      const updated = await firstValueFrom(this.orderApi.cancelOrder(orderId));
      if (this.isStaleSession(session)) {
        return false;
      }
      this.applyAuthoritativeOrder(updated, session);
      if (this._frozenAttempt()?.orderId === orderId) {
        this.submissionStorage.clear();
        this._frozenAttempt.set(null);
      }
      // Refresh once more asynchronously if inventory release event arrives right after cancellation.
      if (updated.inventoryStatus !== 'RELEASED' && updated.inventoryStatus !== 'FAILED') {
        this.syncReservationMonitoringIfNeeded(updated, session, true);
      }
      this._isCancelling.set(false);
      return true;
    } catch (err: unknown) {
      if (this.isStaleSession(session)) {
        return false;
      }
      this._isCancelling.set(false);
      this._statusMessage.set(
        err instanceof ApiError
          ? err.message
          : 'Cancellation outcome could not be confirmed. Refreshing current order status.',
      );
      this.refreshOrderStatus(orderId);
      return false;
    }
  }

  stopOrderReview(): void {
    this.activeReviewOrderId = null;
    this.monitor.stop();
  }

  private async runFinalRevalidation(
    session: SessionSnapshot,
    mode: 'cart' | 'buyNow',
    reviewedLines: readonly ReviewedOrderLineSnapshot[],
  ): Promise<string | null> {
    if (mode === 'cart') {
      if (this.cartStore.isMutating() || this.cartStore.isUncertain()) {
        return 'Your shopping bag has an unfinished update. Review your bag items before placing your order.';
      }
      try {
        const freshCart = await firstValueFrom(this.cartApi.getCart());
        if (this.isStaleSession(session)) {
          return 'Session changed.';
        }
        const freshItems = freshCart?.items ?? [];
        if (freshItems.length === 0) {
          return 'Your shopping bag is currently empty.';
        }
        if (!areReviewedAndCartLinesEqual(reviewedLines, freshItems)) {
          return 'Your shopping bag changed before order submission. Review updated items before placing your order.';
        }
      } catch (err: unknown) {
        return err instanceof ApiError
          ? err.message
          : 'Unable to confirm your current shopping bag before placing order.';
      }
    }

    try {
      const checks = await firstValueFrom(
        from(reviewedLines).pipe(
          mergeMap(
            (line) =>
              firstValueFrom(this.catalogApi.getProductById(line.productId)).then(
                async (product) => {
                  const available = await firstValueFrom(
                    this.inventoryApi.checkAvailability(line.productId, line.quantity),
                  );
                  return { line, product, available };
                },
              ),
            3,
          ),
          toArray(),
        ),
      );

      for (const { line, product, available } of checks) {
        if (product.status && product.status.toUpperCase() !== 'ACTIVE') {
          return `${product.name} is no longer active for purchase.`;
        }
        const livePrice =
          Number.isFinite(product.finalPrice) && product.finalPrice > 0
            ? product.finalPrice
            : product.price;
        const livePriceCents = toCentsHalfUp(livePrice);
        if (livePriceCents === null || livePriceCents !== line.unitPriceCents) {
          return `${product.name} price changed while reviewing checkout. Review the updated amount before placing your order.`;
        }
        if (!available) {
          return `${product.name} no longer has sufficient stock (${line.quantity} requested).`;
        }
      }

      return null;
    } catch (err: unknown) {
      return err instanceof ApiError
        ? err.message
        : 'Unable to confirm current product prices and stock right now.';
    }
  }

  private async executeOrderCreateRequest(
    session: SessionSnapshot,
    attempt: FrozenOrderSubmissionAttempt,
  ): Promise<PlaceOrderOutcome> {
    try {
      const response = await firstValueFrom(
        this.orderApi.createOrder(attempt.requestPayload, attempt.idempotencyKey),
      );

      if (this.isStaleSession(session)) {
        this.unlockOnAbort();
        return { ok: false, reason: 'auth-required', message: 'Session changed.' };
      }

      const order = response.body.data;
      if (!order || order.customerId !== session.userId) {
        this.dispatchLock = false;
        this.cartStore.setCheckoutLocked(false);
        this._submissionState.set('rejected');
        this._statusMessage.set('Order response ownership could not be verified.');
        return {
          ok: false,
          reason: 'rejected',
          message: 'Order response ownership could not be verified.',
        };
      }

      const completedAttempt: FrozenOrderSubmissionAttempt = {
        ...attempt,
        attemptState: 'order-created',
        orderId: order.id,
        orderNumber: order.orderNumber,
        failureMessage: null,
      };
      this._frozenAttempt.set(completedAttempt);
      this.submissionStorage.saveAttempt(completedAttempt);
      this.draftStorage.clear();
      this.cartStore.setCheckoutLocked(false);
      this._recentOrders.set(null);

      // Authoritative cart reconciliation for cart checkout; Buy Now leaves cart untouched.
      if (attempt.sourceMode === 'cart') {
        this.cartStore.refresh();
      }

      this.activeReviewOrderId = order.id;
      this.applyAuthoritativeOrder(order, session);
      this._orderLoadState.set('loaded');
      this.syncReservationMonitoringIfNeeded(order, session);
      this.dispatchLock = false;

      if (!this.router.url.startsWith(`/checkout/order/${order.id}`)) {
        void this.router.navigate(['/checkout/order', order.id]);
      }

      return {
        ok: true,
        reason: 'created',
        message: 'Order placed successfully.',
        orderId: order.id,
      };
    } catch (err: unknown) {
      if (this.isStaleSession(session)) {
        this.unlockOnAbort();
        return { ok: false, reason: 'auth-required', message: 'Session changed.' };
      }

      this.dispatchLock = false;
      const apiErr = err instanceof ApiError ? err : null;

      if (apiErr && apiErr.status === 409 && apiErr.errorCode === 'IDEMPOTENCY_CONFLICT') {
        const conflictAttempt: FrozenOrderSubmissionAttempt = {
          ...attempt,
          attemptState: 'conflict',
          failureMessage: apiErr.message,
        };
        this._frozenAttempt.set(conflictAttempt);
        this.submissionStorage.saveAttempt(conflictAttempt);
        this._submissionState.set('rejected');
        this._statusMessage.set(apiErr.message);
        return { ok: false, reason: 'conflict', message: apiErr.message };
      }

      if (apiErr && (apiErr.status === 401 || apiErr.status === 403)) {
        this.cartStore.setCheckoutLocked(false);
        this._submissionState.set('rejected');
        this._statusMessage.set(apiErr.message);
        return { ok: false, reason: 'auth-required', message: apiErr.message };
      }

      if (!isUncertainTransportOrServerError(err)) {
        const rejectedMsg =
          apiErr?.message ?? 'Order could not be placed due to validation or availability limits.';
        // Definite pre-persistence rejection (or non-conflict 409 such as INSUFFICIENT_INVENTORY)
        if (
          apiErr &&
          (DEFINITE_PRE_PERSIST_REJECTION_CODES.has(apiErr.errorCode ?? '') ||
            apiErr.status === 400 ||
            apiErr.status === 404 ||
            apiErr.status === 422 ||
            apiErr.status === 409)
        ) {
          this.submissionStorage.clear();
          this._frozenAttempt.set(null);
          this.cartStore.setCheckoutLocked(false);
          this._submissionState.set('rejected');
          this._statusMessage.set(rejectedMsg);
          return { ok: false, reason: 'rejected', message: rejectedMsg };
        }
      }

      // Uncertain network timeout / 5xx / Kafka dispatch error: freeze exact key & payload!
      const uncertainMsg =
        apiErr?.status === 503 && apiErr.errorCode === 'EVENT_PUBLISH_FAILED'
          ? 'Your order may have been saved while inventory dispatch hit a temporary broker error. Retry using the same reference without creating a duplicate order.'
          : 'We lost connection before confirming your order outcome. Retry the exact same submission or inspect your recent orders before starting over.';

      const unknownAttempt: FrozenOrderSubmissionAttempt = {
        ...attempt,
        attemptState: 'outcome-unknown',
        failureMessage: uncertainMsg,
      };
      this._frozenAttempt.set(unknownAttempt);
      this.submissionStorage.saveAttempt(unknownAttempt);
      this._submissionState.set('outcome-unknown');
      this._statusMessage.set(uncertainMsg);
      return { ok: false, reason: 'outcome-unknown', message: uncertainMsg };
    }
  }

  private applyAuthoritativeOrder(order: OrderDto, session: SessionSnapshot): void {
    const attempt = this._frozenAttempt();
    const matchedAttempt =
      attempt &&
      attempt.customerId === session.userId &&
      attempt.orderId === order.id
        ? attempt
        : null;

    const comparison = matchedAttempt
      ? compareReviewedVsAuthoritativeOrder(
          matchedAttempt.reviewedLines,
          matchedAttempt.reviewedEstimateCents,
          order,
        )
      : null;

    const existingAck =
      this._orderView()?.order.id === order.id
        ? this._orderView()!.amountChangeAcknowledged
        : false;

    const eligibility = evaluatePaymentEligibility(order, session.userId, {
      hasItemDiscrepancy: comparison?.hasItemDiscrepancy,
      hasAmountChanged: comparison?.hasAmountChanged,
      amountChangeAcknowledged: existingAck,
    });

    const terminalOrKnown =
      !isKnownOrderStatus(order.orderStatus) ||
      !isKnownOrderPaymentStatus(order.paymentStatus) ||
      !isKnownOrderInventoryStatus(order.inventoryStatus) ||
      order.orderStatus !== 'PENDING' ||
      order.inventoryStatus === 'RESERVED' ||
      order.inventoryStatus === 'FAILED' ||
      order.inventoryStatus === 'RELEASED';

    this._orderView.set({
      order,
      comparison,
      paymentEligibility: eligibility,
      amountChangeAcknowledged: existingAck,
      pollingOutcome: terminalOrKnown ? 'terminal' : 'active',
      reservationStatusMessage: this.deriveStatusMessage(order, eligibility.blockingReason),
    });

    this._submissionState.set(mapOrderToSubmissionState(order, eligibility.eligible));
    this._statusMessage.set(null);

    if (
      matchedAttempt &&
      (order.orderStatus === 'CANCELLED' ||
        order.orderStatus === 'FAILED' ||
        order.paymentStatus === 'COMPLETED' ||
        (order.inventoryStatus === 'RESERVED' &&
          !comparison?.hasItemDiscrepancy &&
          (!comparison?.hasAmountChanged || existingAck)))
    ) {
      this.submissionStorage.clear();
    }
  }

  private syncReservationMonitoringIfNeeded(
    order: OrderDto,
    session: SessionSnapshot,
    releasePollOnCancel = false,
  ): void {
    const needsReservationPoll =
      isKnownOrderStatus(order.orderStatus) &&
      isKnownOrderInventoryStatus(order.inventoryStatus) &&
      order.orderStatus === 'PENDING' &&
      (order.inventoryStatus === 'PENDING' || order.inventoryStatus === 'PARTIALLY_RESERVED');

    const needsCancelReleasePoll =
      releasePollOnCancel &&
      order.orderStatus === 'CANCELLED' &&
      order.inventoryStatus !== 'RELEASED' &&
      order.inventoryStatus !== 'FAILED';

    if (!needsReservationPoll && !needsCancelReleasePoll) {
      this.monitor.stop();
      return;
    }

    this.monitor.startMonitoring(order.id, (event: ReservationPollEvent) => {
      if (this.isStaleSession(session) || this.activeReviewOrderId !== order.id) {
        this.monitor.stop();
        return;
      }

      if (event.kind === 'order-updated') {
        this.applyAuthoritativeOrder(event.order, session);
        if (event.terminal) {
          this.monitor.stop();
        }
        return;
      }

      const current = this._orderView();
      if (!current || current.order.id !== order.id) {
        return;
      }

      if (event.kind === 'status-unavailable') {
        this._orderView.set({
          ...current,
          pollingOutcome: 'status-unavailable',
          reservationStatusMessage: event.message,
        });
        this._submissionState.set('reservation-status-unavailable');
        return;
      }

      if (event.kind === 'timed-out') {
        this._orderView.set({
          ...current,
          pollingOutcome: 'timed-out',
          reservationStatusMessage:
            'Stock confirmation is taking longer than expected. Your order remains saved — use Refresh Order Status to check again.',
        });
      }
    });
  }

  private deriveStatusMessage(order: OrderDto, blockingReason: string | null): string | null {
    if (order.orderStatus === 'FAILED' || order.inventoryStatus === 'FAILED') {
      return order.failureReason ?? 'Inventory reservation could not be completed for one or more items.';
    }
    if (order.orderStatus === 'CANCELLED') {
      return order.inventoryStatus === 'RELEASED'
        ? 'Order cancelled and reserved stock released.'
        : 'Order cancelled. Inventory release confirmation may take a moment.';
    }
    return blockingReason;
  }

  private restoreSavedAttemptIfValid(userId: number): void {
    const recovered = this.submissionStorage.loadValidAttempt(userId);
    if (!recovered) {
      return;
    }
    this._frozenAttempt.set(recovered);
    if (recovered.attemptState === 'outcome-unknown' || recovered.attemptState === 'submitting') {
      this._submissionState.set('outcome-unknown');
      this._statusMessage.set(
        recovered.failureMessage ??
          'A previous order submission in this session has an unconfirmed outcome. Replay the frozen submission or inspect recent orders.',
      );
      if (recovered.sourceMode === 'cart') {
        this.cartStore.setCheckoutLocked(true);
      }
    } else if (recovered.attemptState === 'conflict') {
      this._submissionState.set('rejected');
      this._statusMessage.set(
        recovered.failureMessage ??
          'An idempotency key conflict prevented repeating the previous order attempt.',
      );
      if (recovered.sourceMode === 'cart') {
        this.cartStore.setCheckoutLocked(true);
      }
    } else if (recovered.attemptState === 'order-created' && recovered.orderId !== null) {
      this._submissionState.set('order-created');
    }
  }

  private captureSession(): SessionSnapshot | null {
    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      return null;
    }
    return {
      epoch: this.authStore.sessionEpoch(),
      userId,
    };
  }

  private isStaleSession(session: SessionSnapshot): boolean {
    return (
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== session.epoch ||
      this.authStore.user()?.userId !== session.userId
    );
  }

  private unlockOnAbort(): void {
    this.dispatchLock = false;
    this.cartStore.setCheckoutLocked(false);
  }

  private resetForSessionBoundary(): void {
    this.monitor.stop();
    this.dispatchLock = false;
    this.activeReviewOrderId = null;
    this.lastSyncedEpoch = null;
    this.lastSyncedUserId = null;
    this._submissionState.set('idle');
    this._statusMessage.set(null);
    this._precheckNeedsReview.set(false);
    this._frozenAttempt.set(null);
    this._orderView.set(null);
    this._orderLoadState.set('idle');
    this._orderLoadError.set(null);
    this._orderLoadStatus.set(null);
    this._isCancelling.set(false);
    this._recentOrders.set(null);
    this._recentOrdersLoading.set(false);
    this.submissionStorage.clear();
    this.cartStore.setCheckoutLocked(false);
  }
}
