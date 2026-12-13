import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { firstValueFrom, Subscription } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { CartApiService } from './cart-api.service';
import {
  CART_MAX_ITEM_QUANTITY,
  CartDto,
  CartLoadStatus,
  CartMutationResult,
  CartMutationStatus,
  CartOperationKind,
} from './cart.model';

interface CapturedSession {
  readonly epoch: number;
  readonly userId: number;
}

export interface ActiveCartOperation {
  readonly kind: CartOperationKind;
  readonly productId?: number;
}

const DEFINITE_REJECTION_STATUSES = new Set([400, 404, 409, 422]);

function isUncertainFailure(err: unknown): boolean {
  if (!(err instanceof ApiError)) {
    return true;
  }
  if (err.isNetworkError || err.status === 0) {
    return true;
  }
  if (err.status === 401 || err.status === 403) {
    return false;
  }
  if (DEFINITE_REJECTION_STATUSES.has(err.status)) {
    return false;
  }
  return (
    err.status >= 500 ||
    err.kind === 'NETWORK' ||
    err.kind === 'GATEWAY' ||
    err.kind === 'SERVER' ||
    err.kind === 'UNKNOWN'
  );
}

/**
 * Single authoritative shopping cart store backed by Gateway `/api/cart/**`.
 * Enforces `AuthStore.sessionEpoch` & `userId` isolation, serializes cart mutations
 * cleanly without `switchMap` write cancellation, prevents stale GET overwrites,
 * validates combined add quantities against live inventory, and reconciles
 * interrupted mutations via a single authoritative `GET /api/cart`.
 */
@Injectable({ providedIn: 'root' })
export class CartStore {
  private readonly cartApi = inject(CartApiService);
  private readonly inventoryApi = inject(InventoryApiService);
  private readonly authStore = inject(AuthStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _cart = signal<CartDto | null>(null);
  private readonly _status = signal<CartLoadStatus>('idle');
  private readonly _errorMessage = signal<string | null>(null);

  private readonly _mutationStatus = signal<CartMutationStatus>('idle');
  private readonly _mutationMessage = signal<string | null>(null);
  private readonly _activeOperation = signal<ActiveCartOperation | null>(null);
  private readonly _pendingAddIds = signal<ReadonlySet<number>>(new Set());
  private readonly _checkoutLocked = signal(false);

  private activeReadSubscription: Subscription | null = null;
  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;
  private stateRevision = 0;
  private mutationQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  readonly cart = this._cart.asReadonly();
  readonly status = this._status.asReadonly();
  readonly errorMessage = this._errorMessage.asReadonly();

  readonly mutationStatus = this._mutationStatus.asReadonly();
  readonly mutationMessage = this._mutationMessage.asReadonly();
  readonly activeOperation = this._activeOperation.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly hasError = computed(() => this._status() === 'error');
  readonly isMutating = computed(() => this._mutationStatus() === 'mutating');
  readonly isUncertain = computed(() => this._mutationStatus() === 'uncertain');
  readonly isCheckoutLocked = this._checkoutLocked.asReadonly();

  readonly items = computed(() => {
    if (!this.authStore.isAuthenticated() || this._status() === 'error') {
      return [];
    }
    return this._cart()?.items ?? [];
  });

  readonly totalItems = computed(() => {
    if (!this.authStore.isAuthenticated() || this._status() === 'error') {
      return null;
    }
    const cart = this._cart();
    if (!cart) {
      return null;
    }
    return Number.isFinite(cart.totalItems)
      ? Math.max(0, Math.trunc(cart.totalItems))
      : cart.items.reduce((sum, item) => sum + item.quantity, 0);
  });

  readonly subtotal = computed(() => {
    if (!this.authStore.isAuthenticated() || this._status() === 'error') {
      return 0;
    }
    return this._cart()?.subtotal ?? 0;
  });

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;

      untracked(() => {
        if (!authenticated || userId === null) {
          this.resetLocalState();
          return;
        }
        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          this.resetForAccountSwitch(epoch, userId);
          this.refresh();
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.disposed = true;
      this.activeReadSubscription?.unsubscribe();
      this.activeReadSubscription = null;
    });
  }

  quantityInCart(productId: number): number {
    if (!this.authStore.isAuthenticated() || this._status() !== 'loaded') {
      return 0;
    }
    return this._cart()?.items.find((item) => item.productId === productId)?.quantity ?? 0;
  }

  isAddingProduct(productId: number): boolean {
    return this._pendingAddIds().has(productId);
  }

  clearMutationFeedback(): void {
    if (this._mutationStatus() !== 'mutating') {
      this._mutationStatus.set('idle');
      this._mutationMessage.set(null);
    }
  }

  setCheckoutLocked(locked: boolean): void {
    this._checkoutLocked.set(locked);
  }

  refresh(options: { readonly silentIfLoaded?: boolean } = {}): void {
    const session = this.captureAuthenticatedSession();
    if (!session) {
      this.resetLocalState();
      return;
    }

    if (
      options.silentIfLoaded &&
      this._status() === 'loaded' &&
      this._cart() !== null &&
      this._mutationStatus() !== 'uncertain'
    ) {
      return;
    }

    this.activeReadSubscription?.unsubscribe();
    const readRevision = this.stateRevision;
    this._status.set('loading');
    this._errorMessage.set(null);

    this.activeReadSubscription = this.cartApi.getCart().subscribe({
      next: (cart) => {
        if (this.isStaleRead(session, readRevision)) {
          return;
        }
        this._cart.set(cart);
        this._status.set('loaded');
        this._errorMessage.set(null);
        if (this._mutationStatus() === 'uncertain') {
          this._mutationStatus.set('idle');
          this._mutationMessage.set(null);
        }
      },
      error: (err: unknown) => {
        if (this.isStaleRead(session, readRevision)) {
          return;
        }
        const message =
          err instanceof ApiError ? err.message : 'Unable to load your shopping bag right now.';
        this._cart.set(null);
        this._errorMessage.set(message);
        this._status.set('error');
      },
    });
  }

  addItem(productId: number, quantity: number): Promise<CartMutationResult> {
    const initialSession = this.captureAuthenticatedSession();
    if (!initialSession) {
      return Promise.resolve({
        ok: false,
        outcome: 'auth-required',
        message: 'Sign in to add items to your shopping bag.',
        errorCode: 'AUTH_REQUIRED',
      });
    }

    if (!Number.isSafeInteger(productId) || productId < 1) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        message: 'Invalid product identifier.',
        errorCode: 'INVALID_PRODUCT_ID',
      });
    }
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > CART_MAX_ITEM_QUANTITY
    ) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        message: `Quantity must be a whole number between 1 and ${CART_MAX_ITEM_QUANTITY}.`,
        errorCode: 'INVALID_QUANTITY',
      });
    }

    if (this._pendingAddIds().has(productId)) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        message: 'Already adding this product to your bag.',
        errorCode: 'DUPLICATE_IN_FLIGHT',
      });
    }

    const nextPending = new Set(this._pendingAddIds());
    nextPending.add(productId);
    this._pendingAddIds.set(nextPending);

    return this.enqueueMutation(
      initialSession,
      { kind: 'add', productId },
      async (session) => {
        // Ensure cart is loaded cleanly so cumulative quantity check reflects server reality.
        if (this._cart() === null || this._status() === 'error') {
          const loaded = await this.fetchAuthoritativeCart(session);
          if (!loaded.ok) {
            return {
              ok: false,
              outcome: 'rejected',
              message:
                loaded.message || 'Unable to verify existing bag contents before adding.',
              errorCode: 'CART_UNAVAILABLE',
            };
          }
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
        }

        const existingQty =
          this._cart()?.items.find((item) => item.productId === productId)?.quantity ?? 0;
        const projectedQty = existingQty + quantity;

        if (projectedQty > CART_MAX_ITEM_QUANTITY) {
          const msg =
            existingQty > 0
              ? `You already have ${existingQty} in your bag. Maximum allowed quantity per item is ${CART_MAX_ITEM_QUANTITY}.`
              : `Maximum allowed quantity per item is ${CART_MAX_ITEM_QUANTITY}.`;
          this._mutationStatus.set('error');
          this._mutationMessage.set(msg);
          return {
            ok: false,
            outcome: 'rejected',
            message: msg,
            errorCode: 'QUANTITY_LIMIT_EXCEEDED',
          };
        }

        try {
          const sufficient = await firstValueFrom(
            this.inventoryApi.checkAvailability(productId, projectedQty),
          );
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
          if (!sufficient) {
            const msg =
              existingQty > 0
                ? `Insufficient stock for combined bag quantity (${existingQty} already in bag, total ${projectedQty} requested).`
                : 'Requested quantity exceeds currently available warehouse stock.';
            this._mutationStatus.set('error');
            this._mutationMessage.set(msg);
            return {
              ok: false,
              outcome: 'rejected',
              message: msg,
              errorCode: 'INSUFFICIENT_INVENTORY',
            };
          }
        } catch (stockErr: unknown) {
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
          const msg =
            stockErr instanceof ApiError
              ? stockErr.message
              : 'Unable to confirm stock availability right now.';
          this._mutationStatus.set('error');
          this._mutationMessage.set(msg);
          return {
            ok: false,
            outcome: 'rejected',
            message: msg,
            errorCode: 'INVENTORY_CHECK_FAILED',
          };
        }

        try {
          const updatedCart = await firstValueFrom(this.cartApi.addItem(productId, quantity));
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
          this.commitAuthoritativeCart(updatedCart);
          return {
            ok: true,
            outcome: 'success',
            message: 'Item added to your shopping bag.',
            errorCode: null,
            cart: updatedCart,
          };
        } catch (err: unknown) {
          return this.handleMutationFailure(session, err, 'Unable to add item to bag.');
        }
      },
    ).finally(() => {
      const updated = new Set(this._pendingAddIds());
      updated.delete(productId);
      this._pendingAddIds.set(updated);
    });
  }

  updateQuantity(productId: number, nextQuantity: number): Promise<CartMutationResult> {
    const initialSession = this.captureAuthenticatedSession();
    if (!initialSession) {
      return Promise.resolve({
        ok: false,
        outcome: 'auth-required',
        message: 'Sign in to update your shopping bag.',
        errorCode: 'AUTH_REQUIRED',
      });
    }

    if (!Number.isSafeInteger(productId) || productId < 1) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        message: 'Invalid product identifier.',
        errorCode: 'INVALID_PRODUCT_ID',
      });
    }
    if (
      !Number.isSafeInteger(nextQuantity) ||
      nextQuantity < 0 ||
      nextQuantity > CART_MAX_ITEM_QUANTITY
    ) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        message: `Quantity must be a whole number between 0 and ${CART_MAX_ITEM_QUANTITY}.`,
        errorCode: 'INVALID_QUANTITY',
      });
    }

    return this.enqueueMutation(
      initialSession,
      { kind: 'update', productId },
      async (session) => {
        const currentQty =
          this._cart()?.items.find((item) => item.productId === productId)?.quantity ?? 0;

        if (nextQuantity === currentQty && this._status() === 'loaded') {
          const existingCart = this._cart();
          if (existingCart) {
            this._mutationStatus.set('idle');
            this._mutationMessage.set(null);
            return {
              ok: true,
              outcome: 'success',
              message: 'Bag quantity unchanged.',
              errorCode: null,
              cart: existingCart,
            };
          }
        }

        // Pre-verify stock only on positive quantity increases; decreases and 0 removals proceed
        // directly so client validation never traps items during transient stock outages.
        if (nextQuantity > currentQty && nextQuantity > 0) {
          try {
            const sufficient = await firstValueFrom(
              this.inventoryApi.checkAvailability(productId, nextQuantity),
            );
            if (this.isStaleSession(session)) {
              return this.abortedSessionResult();
            }
            if (!sufficient) {
              const msg = `Requested quantity (${nextQuantity}) exceeds currently available warehouse stock.`;
              this._mutationStatus.set('error');
              this._mutationMessage.set(msg);
              return {
                ok: false,
                outcome: 'rejected',
                message: msg,
                errorCode: 'INSUFFICIENT_INVENTORY',
              };
            }
          } catch (stockErr: unknown) {
            if (this.isStaleSession(session)) {
              return this.abortedSessionResult();
            }
            const msg =
              stockErr instanceof ApiError
                ? stockErr.message
                : 'Unable to verify stock for quantity increase right now.';
            this._mutationStatus.set('error');
            this._mutationMessage.set(msg);
            return {
              ok: false,
              outcome: 'rejected',
              message: msg,
              errorCode: 'INVENTORY_CHECK_FAILED',
            };
          }
        }

        try {
          const updatedCart = await firstValueFrom(
            this.cartApi.updateItem(productId, nextQuantity),
          );
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
          this.commitAuthoritativeCart(updatedCart);
          return {
            ok: true,
            outcome: 'success',
            message:
              nextQuantity === 0 ? 'Item removed from bag.' : 'Shopping bag quantity updated.',
            errorCode: null,
            cart: updatedCart,
          };
        } catch (err: unknown) {
          return this.handleMutationFailure(
            session,
            err,
            'Unable to update item quantity.',
          );
        }
      },
    );
  }

  removeItem(productId: number): Promise<CartMutationResult> {
    const initialSession = this.captureAuthenticatedSession();
    if (!initialSession) {
      return Promise.resolve({
        ok: false,
        outcome: 'auth-required',
        message: 'Sign in to update your shopping bag.',
        errorCode: 'AUTH_REQUIRED',
      });
    }

    if (!Number.isSafeInteger(productId) || productId < 1) {
      return Promise.resolve({
        ok: false,
        outcome: 'rejected',
        message: 'Invalid product identifier.',
        errorCode: 'INVALID_PRODUCT_ID',
      });
    }

    return this.enqueueMutation(
      initialSession,
      { kind: 'remove', productId },
      async (session) => {
        try {
          const updatedCart = await firstValueFrom(this.cartApi.removeItem(productId));
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
          this.commitAuthoritativeCart(updatedCart);
          return {
            ok: true,
            outcome: 'success',
            message: 'Item removed from your shopping bag.',
            errorCode: null,
            cart: updatedCart,
          };
        } catch (err: unknown) {
          return this.handleMutationFailure(
            session,
            err,
            'Unable to remove item from bag.',
          );
        }
      },
    );
  }

  clearCart(): Promise<CartMutationResult> {
    const initialSession = this.captureAuthenticatedSession();
    if (!initialSession) {
      return Promise.resolve({
        ok: false,
        outcome: 'auth-required',
        message: 'Sign in to manage your shopping bag.',
        errorCode: 'AUTH_REQUIRED',
      });
    }

    return this.enqueueMutation(
      initialSession,
      { kind: 'clear' },
      async (session) => {
        try {
          await firstValueFrom(this.cartApi.clearCart());
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }

          // DELETE /api/cart returns ApiResponse<Void>, so reconcile via authoritative GET /api/cart.
          const refreshed = await this.fetchAuthoritativeCart(session);
          if (this.isStaleSession(session)) {
            return this.abortedSessionResult();
          }
          if (refreshed.ok) {
            this._mutationStatus.set('idle');
            this._mutationMessage.set(null);
            return {
              ok: true,
              outcome: 'success',
              message: 'Shopping bag cleared.',
              errorCode: null,
              cart: refreshed.cart ?? undefined,
            };
          }

          const fallbackEmpty: CartDto = {
            id: this._cart()?.id ?? null,
            customerId: session.userId,
            items: [],
            subtotal: 0,
            totalItems: 0,
          };
          this.commitAuthoritativeCart(fallbackEmpty);
          return {
            ok: true,
            outcome: 'success',
            message: 'Shopping bag cleared.',
            errorCode: null,
            cart: fallbackEmpty,
          };
        } catch (err: unknown) {
          return this.handleMutationFailure(session, err, 'Unable to clear shopping bag.');
        }
      },
    );
  }

  private enqueueMutation(
    capturedSession: CapturedSession,
    operation: ActiveCartOperation,
    executor: (session: CapturedSession) => Promise<CartMutationResult>,
  ): Promise<CartMutationResult> {
    const run = async (): Promise<CartMutationResult> => {
      if (this.disposed || this.isStaleSession(capturedSession)) {
        return this.abortedSessionResult();
      }
      if (this._checkoutLocked()) {
        return {
          ok: false,
          outcome: 'rejected',
          message: 'Shopping bag changes are paused while checkout order placement is in progress.',
          errorCode: 'CHECKOUT_LOCKED',
        };
      }

      this._activeOperation.set(operation);
      this._mutationStatus.set('mutating');
      this._mutationMessage.set(null);

      try {
        return await executor(capturedSession);
      } finally {
        if (!this.isStaleSession(capturedSession)) {
          this._activeOperation.set(null);
        }
      }
    };

    const next = this.mutationQueue.then(run, run);
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async handleMutationFailure(
    session: CapturedSession,
    err: unknown,
    fallbackMessage: string,
  ): Promise<CartMutationResult> {
    if (this.isStaleSession(session)) {
      return this.abortedSessionResult();
    }

    const apiErr = err instanceof ApiError ? err : null;
    const errorCode = apiErr?.errorCode ?? null;
    const message = apiErr?.message ?? fallbackMessage;

    if (apiErr && (apiErr.status === 401 || apiErr.status === 403)) {
      this._mutationStatus.set('error');
      this._mutationMessage.set(message);
      return {
        ok: false,
        outcome: 'auth-required',
        message,
        errorCode,
      };
    }

    if (!isUncertainFailure(err)) {
      this._mutationStatus.set('error');
      this._mutationMessage.set(message);
      return {
        ok: false,
        outcome: 'rejected',
        message,
        errorCode,
      };
    }

    // Uncertain outcome: NEVER auto-retry writes. Mark uncertain and perform one bounded GET /cart.
    this._mutationStatus.set('uncertain');
    this._mutationMessage.set(
      'Connection was interrupted during your bag update. Checking authoritative bag state...',
    );

    const reconciled = await this.fetchAuthoritativeCart(session);
    if (this.isStaleSession(session)) {
      return this.abortedSessionResult();
    }

    if (reconciled.ok) {
      const recoveredMsg =
        'Confirmation was interrupted, so your shopping bag was refreshed from the server. Review your bag before retrying.';
      this._mutationStatus.set('error');
      this._mutationMessage.set(recoveredMsg);
      return {
        ok: false,
        outcome: 'uncertain-reconciled',
        message: recoveredMsg,
        errorCode,
        cart: reconciled.cart ?? undefined,
      };
    }

    const unconfirmedMsg =
      'Your bag update could not be confirmed, and the server could not be reached to refresh. Retry loading your bag before making changes.';
    this._cart.set(null);
    this._status.set('error');
    this._errorMessage.set(unconfirmedMsg);
    this._mutationStatus.set('uncertain');
    this._mutationMessage.set(unconfirmedMsg);
    return {
      ok: false,
      outcome: 'uncertain-failed',
      message: unconfirmedMsg,
      errorCode,
    };
  }

  private async fetchAuthoritativeCart(
    session: CapturedSession,
  ): Promise<
    | { readonly ok: true; readonly cart: CartDto | null }
    | { readonly ok: false; readonly message: string }
  > {
    this.activeReadSubscription?.unsubscribe();
    this.activeReadSubscription = null;
    const readRevision = ++this.stateRevision;

    try {
      const cart = await firstValueFrom(this.cartApi.getCart());
      if (this.isStaleRead(session, readRevision)) {
        return { ok: false, message: 'Session changed during bag refresh.' };
      }
      this._cart.set(cart);
      this._status.set('loaded');
      this._errorMessage.set(null);
      return { ok: true, cart };
    } catch (err: unknown) {
      if (this.isStaleRead(session, readRevision)) {
        return { ok: false, message: 'Session changed during bag refresh.' };
      }
      const message =
        err instanceof ApiError ? err.message : 'Unable to refresh your shopping bag.';
      this._cart.set(null);
      this._status.set('error');
      this._errorMessage.set(message);
      return { ok: false, message };
    }
  }

  private commitAuthoritativeCart(cart: CartDto): void {
    this.activeReadSubscription?.unsubscribe();
    this.activeReadSubscription = null;
    this.stateRevision += 1;
    this._cart.set(cart);
    this._status.set('loaded');
    this._errorMessage.set(null);
    this._mutationStatus.set('idle');
    this._mutationMessage.set(null);
  }

  private captureAuthenticatedSession(): CapturedSession | null {
    if (!this.authStore.isAuthenticated()) {
      return null;
    }
    const userId = this.authStore.user()?.userId;
    if (userId === undefined || userId === null) {
      return null;
    }
    return {
      epoch: this.authStore.sessionEpoch(),
      userId,
    };
  }

  private isStaleSession(session: CapturedSession): boolean {
    return (
      this.disposed ||
      this.authStore.sessionEpoch() !== session.epoch ||
      !this.authStore.isAuthenticated() ||
      this.authStore.user()?.userId !== session.userId
    );
  }

  private isStaleRead(session: CapturedSession, readRevision: number): boolean {
    return this.isStaleSession(session) || this.stateRevision !== readRevision;
  }

  private abortedSessionResult(): CartMutationResult {
    return {
      ok: false,
      outcome: 'aborted-session',
      message: 'Session changed; previous bag operation discarded.',
      errorCode: 'SESSION_CHANGED',
    };
  }

  private resetForAccountSwitch(epoch: number, userId: number): void {
    this.activeReadSubscription?.unsubscribe();
    this.activeReadSubscription = null;
    this.stateRevision += 1;
    this.lastSyncedEpoch = epoch;
    this.lastSyncedUserId = userId;
    this._cart.set(null);
    this._status.set('idle');
    this._errorMessage.set(null);
    this._mutationStatus.set('idle');
    this._mutationMessage.set(null);
    this._activeOperation.set(null);
    this._pendingAddIds.set(new Set());
    this._checkoutLocked.set(false);
  }

  private resetLocalState(): void {
    this.activeReadSubscription?.unsubscribe();
    this.activeReadSubscription = null;
    this.stateRevision += 1;
    this.lastSyncedEpoch = null;
    this.lastSyncedUserId = null;
    this._cart.set(null);
    this._status.set('idle');
    this._errorMessage.set(null);
    this._mutationStatus.set('idle');
    this._mutationMessage.set(null);
    this._activeOperation.set(null);
    this._pendingAddIds.set(new Set());
    this._checkoutLocked.set(false);
  }
}
