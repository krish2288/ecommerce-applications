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
  from,
  map,
  mergeMap,
  Observable,
  of,
  Subject,
  switchMap,
  toArray,
} from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { CartItemDto } from '../../cart/data/cart.model';
import { CartStore } from '../../cart/data/cart.store';
import { CatalogApiService } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import { InventoryDto } from '../../inventory/data/inventory.model';
import { CheckoutDraftStorage } from './checkout-draft.storage';
import { calculateCheckoutEstimate, toCentsHalfUp } from './checkout-pricing.utils';
import {
  CHECKOUT_MAX_ITEM_QUANTITY,
  CheckoutItemIssueKind,
  CheckoutLineItem,
  CheckoutOrderSubmissionIntent,
  CheckoutPricingEstimate,
  CheckoutResolutionStatus,
  CheckoutRouteIntent,
  SHIPPING_ADDRESS_MAX_LENGTH,
} from './checkout.model';

interface ResolveRequest {
  readonly revision: number;
  readonly sessionEpoch: number;
  readonly userId: number;
  readonly intent: Exclude<CheckoutRouteIntent, { readonly mode: 'invalid' }>;
  readonly cartItemsSnapshot: readonly CartItemDto[];
  readonly cartSignature: string | null;
}

type ResolveOutcome =
  | {
      readonly ok: true;
      readonly request: ResolveRequest;
      readonly items: readonly CheckoutLineItem[];
    }
  | {
      readonly ok: false;
      readonly request: ResolveRequest;
      readonly errorMessage: string;
    };

function cartItemsSignature(items: readonly CartItemDto[], currency = 'INR'): string {
  return `${currency}|` + items
    .map((i) => `${i.productId}:${i.quantity}:${i.unitPrice}`)
    .sort()
    .join('|');
}

function resolveCurrentUnitPrice(product: ProductDto): number {
  const candidate =
    Number.isFinite(product.finalPrice) && product.finalPrice > 0
      ? product.finalPrice
      : product.price;
  return Number.isFinite(candidate) && candidate > 0 ? candidate : 0;
}

/**
 * Cancellation-safe component-scoped checkout store.
 * Strictly isolates `cart` vs `buyNow` checkout sources, revalidates live product prices
 * and stock availability with bounded concurrency, detects mid-checkout cart drift,
 * keeps sensitive shipping fields in memory only, and prepares a read-only order intent
 * without submitting orders in Phase 9.8.2.
 */
@Injectable()
export class CheckoutStore {
  private readonly catalogApi = inject(CatalogApiService);
  private readonly inventoryApi = inject(InventoryApiService);
  private readonly cartStore = inject(CartStore);
  private readonly authStore = inject(AuthStore);
  private readonly draftStorage = inject(CheckoutDraftStorage);
  private readonly destroyRef = inject(DestroyRef);

  private readonly resolveRequests$ = new Subject<ResolveRequest>();

  private readonly _intent = signal<CheckoutRouteIntent>({ mode: 'cart' });
  private readonly _status = signal<CheckoutResolutionStatus>('idle');
  private readonly _statusMessage = signal<string | null>(null);
  private readonly _items = signal<readonly CheckoutLineItem[]>([]);
  private readonly _priceChangesAcknowledged = signal(false);
  private readonly _cartNeedsRevalidation = signal(false);

  private readonly _addressValid = signal(false);
  private readonly _serializedAddress = signal('');

  private activeRevision = 0;
  private lastSyncedEpoch: number | null = null;
  private lastSyncedUserId: number | null = null;
  private resolvedCartSignature: string | null = null;
  private waitingForInitialCart = false;

  readonly intent = this._intent.asReadonly();
  readonly status = this._status.asReadonly();
  readonly statusMessage = this._statusMessage.asReadonly();
  readonly items = this._items.asReadonly();
  readonly priceChangesAcknowledged = this._priceChangesAcknowledged.asReadonly();
  readonly cartNeedsRevalidation = this._cartNeedsRevalidation.asReadonly();
  readonly addressValid = this._addressValid.asReadonly();
  readonly serializedAddress = this._serializedAddress.asReadonly();

  readonly isLoading = computed(() => this._status() === 'loading');
  readonly isBuyNow = computed(() => this._intent().mode === 'buyNow');
  readonly hasPriceChanges = computed(() => this._items().some((i) => i.priceChanged));
  readonly hasBlockingItemIssues = computed(() =>
    this._items().some((i) => i.issueKind !== 'none' || !i.stockSufficient),
  );
  readonly hasServiceOutageIssue = computed(() =>
    this._items().some((i) => i.issueKind === 'service-error'),
  );

  readonly pricingEstimate = computed<CheckoutPricingEstimate | null>(() => {
    if (this._intent().mode === 'cart') {
      const cartCurrency = this.cartStore.cart?.()?.currency?.trim().toUpperCase();
      if (cartCurrency && cartCurrency !== 'INR') {
        return null;
      }
    }
    if (this._status() !== 'ready' || this._items().length === 0) {
      return null;
    }
    if (this.hasBlockingItemIssues()) {
      return null;
    }
    return calculateCheckoutEstimate(
      this._items().map((item) => ({
        unitPrice: item.currentUnitPrice,
        quantity: item.quantity,
        sku: item.sku,
        categoryId: item.categoryId,
        categoryName: item.categoryName,
      })),
    );
  });

  readonly isReadyForOrderSubmission = computed(() => {
    if (!this.authStore.isAuthenticated()) {
      return false;
    }
    const currentIntent = this._intent();
    if (currentIntent.mode === 'invalid') {
      return false;
    }
    if (currentIntent.mode === 'cart') {
      const cartCurrency = this.cartStore.cart?.()?.currency?.trim().toUpperCase();
      if (cartCurrency && cartCurrency !== 'INR') {
        return false;
      }
    }
    if (this._status() !== 'ready' || this._items().length === 0) {
      return false;
    }
    if (this._cartNeedsRevalidation() || this.hasBlockingItemIssues()) {
      return false;
    }
    if (this.hasPriceChanges() && !this._priceChangesAcknowledged()) {
      return false;
    }
    if (this.pricingEstimate() === null) {
      return false;
    }
    const address = this._serializedAddress();
    return (
      this._addressValid() &&
      address.length > 0 &&
      address.length <= SHIPPING_ADDRESS_MAX_LENGTH
    );
  });

  readonly submissionIntentPreview = computed<CheckoutOrderSubmissionIntent | null>(() => {
    if (!this.isReadyForOrderSubmission()) {
      return null;
    }
    const intent = this._intent();
    const shippingAddress = this._serializedAddress();
    if (intent.mode === 'buyNow') {
      return {
        mode: 'buyNow',
        shippingAddress,
        items: [{ productId: intent.productId, quantity: intent.quantity }],
      };
    }
    if (intent.mode === 'cart') {
      return {
        mode: 'cart',
        shippingAddress,
      };
    }
    return null;
  });

  constructor() {
    this.resolveRequests$
      .pipe(
        switchMap((request) => {
          const targets: readonly {
            readonly productId: number;
            readonly quantity: number;
            readonly expectedUnitPrice: number | null;
          }[] =
            request.intent.mode === 'buyNow'
              ? [
                  {
                    productId: request.intent.productId,
                    quantity: request.intent.quantity,
                    expectedUnitPrice: null,
                  },
                ]
              : request.cartItemsSnapshot.map((ci) => ({
                  productId: ci.productId,
                  quantity: ci.quantity,
                  expectedUnitPrice: ci.unitPrice,
                }));

          // Bound concurrency to at most 3 concurrent item checks per checkout resolution.
          return from(targets).pipe(
            mergeMap(
              (target, index) =>
                this.revalidateTarget(target).pipe(
                  map((line) => ({ index, line })),
                ),
              3,
            ),
            toArray(),
            map((indexedLines): ResolveOutcome => {
              const ordered = indexedLines
                .sort((a, b) => a.index - b.index)
                .map((entry) => entry.line);
              return { ok: true, request, items: ordered };
            }),
            catchError((err: unknown) => {
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to validate checkout items right now.';
              return of<ResolveOutcome>({ ok: false, request, errorMessage: message });
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((outcome) => {
        if (this.isStaleRequest(outcome.request)) {
          return;
        }
        if (!outcome.ok) {
          this._items.set([]);
          this._status.set('error');
          this._statusMessage.set(outcome.errorMessage);
          return;
        }
        this._items.set(outcome.items);
        this.resolvedCartSignature = outcome.request.cartSignature;
        this._cartNeedsRevalidation.set(false);
        this._priceChangesAcknowledged.set(false);
        this._status.set('ready');
        this._statusMessage.set(null);
      });

    // React cleanly to AuthStore session changes & CartStore updates while active.
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      const userId = this.authStore.user()?.userId ?? null;
      const cartStatus = this.cartStore.status();
      const cartItems = this.cartStore.items();
      const cartUncertain = this.cartStore.isUncertain();
      const cartMutating = this.cartStore.isMutating();
      const currentIntent = this._intent();

      untracked(() => {
        if (!authenticated || userId === null) {
          this.resetForSessionBoundary(true);
          return;
        }

        if (this.lastSyncedEpoch !== epoch || this.lastSyncedUserId !== userId) {
          const isInitialSameSession =
            this.lastSyncedEpoch === null && this.lastSyncedUserId === null;
          this.lastSyncedEpoch = epoch;
          this.lastSyncedUserId = userId;
          if (!isInitialSameSession) {
            this.draftStorage.clear();
            this.resetForSessionBoundary(false);
          }
          if (currentIntent.mode !== 'invalid') {
            this.draftStorage.saveIntent(userId, currentIntent);
            if (!isInitialSameSession || this._status() === 'idle') {
              this.resolveSource(currentIntent);
            }
          } else {
            this._status.set('invalid-route');
            this._statusMessage.set(currentIntent.reason);
          }
          return;
        }

        if (currentIntent.mode !== 'cart') {
          return;
        }

        if (this.waitingForInitialCart) {
          if (cartStatus === 'loaded') {
            this.waitingForInitialCart = false;
            this.dispatchCartSource(cartItems);
          } else if (cartStatus === 'error' || cartUncertain) {
            this.waitingForInitialCart = false;
            this._status.set('error');
            this._statusMessage.set(
              this.cartStore.errorMessage() ??
                'Unable to load your shopping bag before checkout.',
            );
          }
          return;
        }

        if (this._status() === 'ready') {
          const liveCurrency = this.cartStore.cart?.()?.currency?.trim().toUpperCase() || 'INR';
          const liveSig = cartItemsSignature(cartItems, liveCurrency);
          if (
            cartStatus === 'error' ||
            cartUncertain ||
            cartMutating ||
            (this.resolvedCartSignature !== null && liveSig !== this.resolvedCartSignature)
          ) {
            this._cartNeedsRevalidation.set(true);
            this._priceChangesAcknowledged.set(false);
          }
        }
      });
    });
  }

  loadIntent(intent: CheckoutRouteIntent): void {
    this._intent.set(intent);
    this._priceChangesAcknowledged.set(false);
    this._cartNeedsRevalidation.set(false);
    this.resolvedCartSignature = null;
    this.waitingForInitialCart = false;
    this.activeRevision += 1;

    if (intent.mode === 'invalid') {
      this._items.set([]);
      this._status.set('invalid-route');
      this._statusMessage.set(intent.reason);
      return;
    }

    const userId = this.authStore.user()?.userId ?? null;
    if (!this.authStore.isAuthenticated() || userId === null) {
      return;
    }

    this.lastSyncedEpoch = this.authStore.sessionEpoch();
    this.lastSyncedUserId = userId;
    this.draftStorage.saveIntent(userId, intent);
    this.resolveSource(intent);
  }

  revalidate(): void {
    const intent = this._intent();
    if (intent.mode === 'invalid') {
      return;
    }
    this._priceChangesAcknowledged.set(false);
    if (intent.mode === 'cart') {
      this.cartStore.refresh();
      this.waitingForInitialCart = true;
      this._cartNeedsRevalidation.set(false);
      this._status.set('loading');
      this._statusMessage.set(null);
      return;
    }
    this.resolveSource(intent);
  }

  acknowledgePriceChanges(): void {
    this._priceChangesAcknowledged.set(true);
  }

  updateShippingAddressState(valid: boolean, serializedAddress: string): void {
    this._addressValid.set(valid);
    this._serializedAddress.set(serializedAddress);
  }

  private resolveSource(
    intent: Exclude<CheckoutRouteIntent, { readonly mode: 'invalid' }>,
  ): void {
    if (intent.mode === 'buyNow') {
      const userId = this.authStore.user()?.userId;
      if (!this.authStore.isAuthenticated() || userId === undefined) {
        return;
      }
      const revision = ++this.activeRevision;
      this._status.set('loading');
      this._statusMessage.set(null);
      this.resolveRequests$.next({
        revision,
        sessionEpoch: this.authStore.sessionEpoch(),
        userId,
        intent,
        cartItemsSnapshot: [],
        cartSignature: null,
      });
      return;
    }

    const cartStatus = this.cartStore.status();
    if (cartStatus === 'error' || this.cartStore.isUncertain()) {
      this._items.set([]);
      this._status.set('error');
      this._statusMessage.set(
        this.cartStore.errorMessage() ??
          'Unable to verify your shopping bag right now. Please retry.',
      );
      return;
    }

    if (cartStatus === 'idle' || cartStatus === 'loading') {
      this.waitingForInitialCart = true;
      this._status.set('loading');
      this._statusMessage.set(null);
      if (cartStatus === 'idle') {
        this.cartStore.refresh();
      }
      return;
    }

    this.dispatchCartSource(this.cartStore.items());
  }

  private dispatchCartSource(cartItems: readonly CartItemDto[]): void {
    const userId = this.authStore.user()?.userId;
    if (!this.authStore.isAuthenticated() || userId === undefined) {
      return;
    }

    if (cartItems.length === 0) {
      this.activeRevision += 1;
      this._items.set([]);
      this._status.set('empty-cart');
      this._statusMessage.set('Your shopping bag is currently empty.');
      return;
    }

    const cartCurrency = this.cartStore.cart?.()?.currency?.trim().toUpperCase() || 'INR';
    if (cartCurrency !== 'INR') {
      this.activeRevision += 1;
      this._items.set([]);
      this._status.set('error');
      this._statusMessage.set(
        `Your shopping bag contains items priced in ${cartCurrency} from an earlier currency version. Clear your shopping bag before checking out in INR.`,
      );
      return;
    }

    const revision = ++this.activeRevision;
    this._status.set('loading');
    this._statusMessage.set(null);
    this.resolveRequests$.next({
      revision,
      sessionEpoch: this.authStore.sessionEpoch(),
      userId,
      intent: { mode: 'cart' },
      cartItemsSnapshot: cartItems,
      cartSignature: cartItemsSignature(cartItems, cartCurrency),
    });
  }

  private revalidateTarget(target: {
    readonly productId: number;
    readonly quantity: number;
    readonly expectedUnitPrice: number | null;
  }): Observable<CheckoutLineItem> {
    return this.catalogApi.getProductById(target.productId).pipe(
      switchMap((product) => {
        const currentPrice = resolveCurrentUnitPrice(product);
        const expectedCents =
          target.expectedUnitPrice !== null ? toCentsHalfUp(target.expectedUnitPrice) : null;
        const currentCents = toCentsHalfUp(currentPrice);
        const priceChanged =
          expectedCents !== null && currentCents !== null && expectedCents !== currentCents;
        const lineSubtotal =
          currentCents !== null ? (currentCents * target.quantity) / 100 : 0;

        const isActive = !product.status || product.status.toUpperCase() === 'ACTIVE';
        if (!isActive) {
          return of<CheckoutLineItem>({
            productId: product.id,
            sku: product.sku,
            name: product.name,
            categoryId: product.categoryId ?? null,
            categoryName: product.categoryName ?? null,
            imageUrl: product.imageUrl,
            expectedUnitPrice: target.expectedUnitPrice,
            currentUnitPrice: currentPrice,
            quantity: target.quantity,
            lineSubtotal,
            priceChanged,
            availableQuantity: null,
            stockSufficient: false,
            issueKind: 'inactive',
            issueMessage: `${product.name} is currently unavailable and cannot be ordered.`,
          });
        }

        if (target.quantity < 1 || target.quantity > CHECKOUT_MAX_ITEM_QUANTITY) {
          return of<CheckoutLineItem>({
            productId: product.id,
            sku: product.sku,
            name: product.name,
            categoryId: product.categoryId ?? null,
            categoryName: product.categoryName ?? null,
            imageUrl: product.imageUrl,
            expectedUnitPrice: target.expectedUnitPrice,
            currentUnitPrice: currentPrice,
            quantity: target.quantity,
            lineSubtotal,
            priceChanged,
            availableQuantity: null,
            stockSufficient: false,
            issueKind: 'insufficient-stock',
            issueMessage: `Quantity must be between 1 and ${CHECKOUT_MAX_ITEM_QUANTITY}.`,
          });
        }

        return forkJoin({
          inventory: this.inventoryApi.getInventoryByProductId(product.id),
          sufficient: this.inventoryApi.checkAvailability(product.id, target.quantity),
        }).pipe(
          map(({ inventory, sufficient }): CheckoutLineItem => {
            const avail = inventory.availableQuantity;
            const ok = sufficient && avail >= target.quantity;
            let issueKind: CheckoutItemIssueKind = 'none';
            let issueMessage: string | null = null;
            if (!ok) {
              issueKind = 'insufficient-stock';
              issueMessage =
                avail <= 0
                  ? `${product.name} is currently out of stock.`
                  : `Only ${avail} available in stock (${target.quantity} requested).`;
            }
            return {
              productId: product.id,
              sku: product.sku,
              name: product.name,
              categoryId: product.categoryId ?? null,
              categoryName: product.categoryName ?? null,
              imageUrl: product.imageUrl,
              expectedUnitPrice: target.expectedUnitPrice,
              currentUnitPrice: currentPrice,
              quantity: target.quantity,
              lineSubtotal,
              priceChanged,
              availableQuantity: avail,
              stockSufficient: ok,
              issueKind,
              issueMessage,
            };
          }),
          catchError((invErr: unknown) => {
            const isNotFound = invErr instanceof ApiError && invErr.status === 404;
            return of<CheckoutLineItem>({
              productId: product.id,
              sku: product.sku,
              name: product.name,
              categoryId: product.categoryId ?? null,
              categoryName: product.categoryName ?? null,
              imageUrl: product.imageUrl,
              expectedUnitPrice: target.expectedUnitPrice,
              currentUnitPrice: currentPrice,
              quantity: target.quantity,
              lineSubtotal,
              priceChanged,
              availableQuantity: null,
              stockSufficient: false,
              issueKind: isNotFound ? 'inventory-unavailable' : 'service-error',
              issueMessage: isNotFound
                ? `Stock status cannot be confirmed for ${product.name}.`
                : `Inventory check temporarily unavailable for ${product.name}.`,
            });
          }),
        );
      }),
      catchError((catErr: unknown) => {
        const isNotFound = catErr instanceof ApiError && catErr.status === 404;
        return of<CheckoutLineItem>({
          productId: target.productId,
          sku: `SKU-${target.productId}`,
          name: `Product #${target.productId}`,
          imageUrl: null,
          expectedUnitPrice: target.expectedUnitPrice,
          currentUnitPrice: target.expectedUnitPrice ?? 0,
          quantity: target.quantity,
          lineSubtotal: (target.expectedUnitPrice ?? 0) * target.quantity,
          priceChanged: false,
          availableQuantity: null,
          stockSufficient: false,
          issueKind: isNotFound ? 'not-found' : 'service-error',
          issueMessage: isNotFound
            ? 'This product is no longer available in our catalog.'
            : 'Unable to verify product details right now.',
        });
      }),
    );
  }

  private isStaleRequest(req: ResolveRequest): boolean {
    return (
      req.revision !== this.activeRevision ||
      !this.authStore.isAuthenticated() ||
      this.authStore.sessionEpoch() !== req.sessionEpoch ||
      this.authStore.user()?.userId !== req.userId
    );
  }

  private resetForSessionBoundary(clearDraftStorage: boolean): void {
    this.activeRevision += 1;
    this.waitingForInitialCart = false;
    this.resolvedCartSignature = null;
    this._items.set([]);
    this._priceChangesAcknowledged.set(false);
    this._cartNeedsRevalidation.set(false);
    this._addressValid.set(false);
    this._serializedAddress.set('');
    this._status.set('idle');
    this._statusMessage.set(null);
    if (clearDraftStorage) {
      this.lastSyncedEpoch = null;
      this.lastSyncedUserId = null;
      this.draftStorage.clear();
    }
  }
}
