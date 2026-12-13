import { computed, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, forkJoin, map, of, Subject, switchMap } from 'rxjs';
import { ApiError } from '../../../core/errors/api-error.model';
import { InventoryApiService } from '../../inventory/data/inventory-api.service';
import {
  AvailabilityCheckStatus,
  InventoryDto,
  InventoryLoadStatus,
  PdpAvailabilitySummary,
} from '../../inventory/data/inventory.model';
import { CatalogApiService } from './catalog-api.service';
import { ProductDto } from './product.model';

export type ProductDetailLoadStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'not-found'
  | 'invalid-id'
  | 'error';

export type RelatedProductsStatus = 'idle' | 'loading' | 'loaded' | 'error';

const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
const JAVA_MAX_INT = 2_147_483_647;

export function parseValidProductId(rawId: string | null | undefined): number | null {
  const trimmed = rawId?.trim() ?? '';
  if (!POSITIVE_INT_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return null;
  }
  return parsed;
}

type ProductOutcome =
  | { readonly ok: true; readonly productId: number; readonly product: ProductDto }
  | {
      readonly ok: false;
      readonly productId: number;
      readonly notFound: boolean;
      readonly message: string;
    };

type InventoryOutcome =
  | {
      readonly ok: true;
      readonly productId: number;
      readonly inventory: InventoryDto;
      readonly initialAvailable: boolean;
    }
  | {
      readonly ok: false;
      readonly productId: number;
      readonly notFound: boolean;
      readonly message: string;
    };

type QuantityCheckOutcome =
  | {
      readonly ok: true;
      readonly productId: number;
      readonly quantity: number;
      readonly sufficient: boolean;
    }
  | {
      readonly ok: false;
      readonly productId: number;
      readonly quantity: number;
      readonly message: string;
    };

type RelatedOutcome =
  | { readonly ok: true; readonly productId: number; readonly items: readonly ProductDto[] }
  | { readonly ok: false; readonly productId: number; readonly message: string };

/**
 * Route-scoped reactive store coordinating product details, live warehouse inventory,
 * quantity verification, and related same-category products with switchMap cancellation.
 */
@Injectable()
export class ProductDetailsStore {
  private readonly catalogApi = inject(CatalogApiService);
  private readonly inventoryApi = inject(InventoryApiService);

  private readonly productRequests$ = new Subject<number>();
  private readonly inventoryRequests$ = new Subject<number>();
  private readonly quantityRequests$ = new Subject<{
    readonly productId: number;
    readonly quantity: number;
  }>();
  private readonly relatedRequests$ = new Subject<{
    readonly productId: number;
    readonly categoryId: number;
  }>();

  private readonly _productId = signal<number | null>(null);
  private readonly _productStatus = signal<ProductDetailLoadStatus>('idle');
  private readonly _product = signal<ProductDto | null>(null);
  private readonly _productError = signal<string | null>(null);

  private readonly _inventoryStatus = signal<InventoryLoadStatus>('idle');
  private readonly _inventory = signal<InventoryDto | null>(null);
  private readonly _inventoryError = signal<string | null>(null);

  private readonly _quantity = signal<number>(1);
  private readonly _quantityValidationError = signal<string | null>(null);
  private readonly _availabilityCheckStatus = signal<AvailabilityCheckStatus>('idle');
  private readonly _availabilityCheckPassed = signal<boolean | null>(null);
  private readonly _availabilityCheckError = signal<string | null>(null);

  private readonly _relatedStatus = signal<RelatedProductsStatus>('idle');
  private readonly _relatedProducts = signal<readonly ProductDto[]>([]);
  private readonly _relatedError = signal<string | null>(null);

  readonly productId = this._productId.asReadonly();
  readonly productStatus = this._productStatus.asReadonly();
  readonly product = this._product.asReadonly();
  readonly productError = this._productError.asReadonly();

  readonly inventoryStatus = this._inventoryStatus.asReadonly();
  readonly inventory = this._inventory.asReadonly();
  readonly inventoryError = this._inventoryError.asReadonly();

  readonly quantity = this._quantity.asReadonly();
  readonly quantityValidationError = this._quantityValidationError.asReadonly();
  readonly availabilityCheckStatus = this._availabilityCheckStatus.asReadonly();

  readonly relatedStatus = this._relatedStatus.asReadonly();
  readonly relatedProducts = this._relatedProducts.asReadonly();
  readonly relatedError = this._relatedError.asReadonly();

  readonly isProductActive = computed(() => {
    const p = this._product();
    return Boolean(p && (!p.status || p.status.toUpperCase() === 'ACTIVE'));
  });

  readonly availabilitySummary = computed<PdpAvailabilitySummary>(() => {
    const product = this._product();
    if (!product || this._productStatus() !== 'loaded') {
      return {
        kind: 'checking',
        badgeLabel: 'Checking',
        headline: 'Verifying product availability...',
        detail: 'Waiting for catalog details before checking stock.',
        canPurchase: false,
        canAdjustQuantity: false,
        availableQuantity: null,
        lowStock: false,
      };
    }

    const normalizedStatus = (product.status ?? 'ACTIVE').toUpperCase();
    if (normalizedStatus !== 'ACTIVE') {
      const label =
        normalizedStatus === 'DISCONTINUED' ? 'Discontinued' : 'Currently Unavailable';
      return {
        kind: 'product-unavailable',
        badgeLabel: label,
        headline:
          normalizedStatus === 'DISCONTINUED'
            ? 'This item has been discontinued.'
            : 'This item is currently inactive in our catalog.',
        detail: 'Ordering is disabled while this item is marked unavailable.',
        canPurchase: false,
        canAdjustQuantity: false,
        availableQuantity: null,
        lowStock: false,
      };
    }

    const invStatus = this._inventoryStatus();
    if (invStatus === 'idle' || invStatus === 'loading') {
      return {
        kind: 'checking',
        badgeLabel: 'Checking Stock',
        headline: 'Checking live warehouse stock...',
        detail: 'Verifying real-time availability before purchase actions.',
        canPurchase: false,
        canAdjustQuantity: false,
        availableQuantity: null,
        lowStock: false,
      };
    }

    if (invStatus === 'not-found') {
      return {
        kind: 'inventory-unavailable',
        badgeLabel: 'Stock Record Unavailable',
        headline: 'Warehouse stock information is not available for this item yet.',
        detail:
          'This product does not currently have an active inventory record. Ordering is disabled.',
        canPurchase: false,
        canAdjustQuantity: false,
        availableQuantity: null,
        lowStock: false,
      };
    }

    if (invStatus === 'error') {
      return {
        kind: 'service-unavailable',
        badgeLabel: 'Stock Check Unavailable',
        headline: 'Live stock verification is temporarily unavailable.',
        detail:
          this._inventoryError() ??
          'We could not verify current stock levels. Please retry in a moment.',
        canPurchase: false,
        canAdjustQuantity: false,
        availableQuantity: null,
        lowStock: false,
      };
    }

    const inv = this._inventory();
    if (!inv || inv.availableQuantity <= 0 || inv.stockStatus === 'OUT_OF_STOCK') {
      return {
        kind: 'out-of-stock',
        badgeLabel: 'Out of Stock',
        headline: '0 units currently in stock',
        detail:
          'All available units are currently allocated or sold through. Ordering is paused until restock.',
        canPurchase: false,
        canAdjustQuantity: false,
        availableQuantity: 0,
        lowStock: false,
      };
    }

    if (this._availabilityCheckStatus() === 'error') {
      return {
        kind: 'service-unavailable',
        badgeLabel: 'Stock Check Unavailable',
        headline: 'Unable to verify availability for the selected quantity.',
        detail:
          this._availabilityCheckError() ??
          'Live quantity verification failed. Please retry stock check.',
        canPurchase: false,
        canAdjustQuantity: true,
        availableQuantity: inv.availableQuantity,
        lowStock: inv.stockStatus === 'LOW_STOCK',
      };
    }

    if (this._availabilityCheckStatus() === 'checking') {
      return {
        kind: 'checking',
        badgeLabel: 'Verifying Quantity',
        headline: `Checking availability for ${this._quantity()} ${
          this._quantity() === 1 ? 'unit' : 'units'
        }...`,
        detail: `${inv.availableQuantity} unit(s) currently reported in warehouse stock.`,
        canPurchase: false,
        canAdjustQuantity: true,
        availableQuantity: inv.availableQuantity,
        lowStock: inv.stockStatus === 'LOW_STOCK',
      };
    }

    const requestedQty = this._quantity();
    const checkPassed = this._availabilityCheckPassed();
    const localInputError = this._quantityValidationError();

    if (localInputError) {
      return {
        kind: 'insufficient-quantity',
        badgeLabel:
          requestedQty > inv.availableQuantity ? 'Quantity Exceeds Stock' : 'Invalid Quantity',
        headline: localInputError,
        detail: `Maximum available quantity is ${inv.availableQuantity}.`,
        canPurchase: false,
        canAdjustQuantity: true,
        availableQuantity: inv.availableQuantity,
        lowStock: inv.stockStatus === 'LOW_STOCK',
      };
    }

    if (requestedQty > inv.availableQuantity || checkPassed === false) {
      return {
        kind: 'insufficient-quantity',
        badgeLabel: 'Insufficient Stock',
        headline: `Only ${inv.availableQuantity} ${
          inv.availableQuantity === 1 ? 'unit is' : 'units are'
        } currently available.`,
        detail: `Reduce quantity to ${inv.availableQuantity} or fewer to match warehouse availability.`,
        canPurchase: false,
        canAdjustQuantity: true,
        availableQuantity: inv.availableQuantity,
        lowStock: inv.stockStatus === 'LOW_STOCK',
      };
    }

    const isLowStock =
      inv.stockStatus === 'LOW_STOCK' || inv.availableQuantity <= inv.reorderLevel;

    return {
      kind: 'in-stock',
      badgeLabel: isLowStock ? `Low Stock · ${inv.availableQuantity} Left` : 'Available',
      headline: isLowStock
        ? `Only ${inv.availableQuantity} remaining in stock`
        : `${inv.availableQuantity} ready for dispatch`,
      detail: 'Verified against live warehouse inventory.',
      canPurchase: true,
      canAdjustQuantity: true,
      availableQuantity: inv.availableQuantity,
      lowStock: isLowStock,
    };
  });

  constructor() {
    this.productRequests$
      .pipe(
        switchMap((productId) => {
          this._productStatus.set('loading');
          this._product.set(null);
          this._productError.set(null);
          this._inventoryStatus.set('idle');
          this._inventory.set(null);
          this._inventoryError.set(null);
          this._quantity.set(1);
          this._quantityValidationError.set(null);
          this._availabilityCheckStatus.set('idle');
          this._availabilityCheckPassed.set(null);
          this._availabilityCheckError.set(null);
          this._relatedStatus.set('idle');
          this._relatedProducts.set([]);
          this._relatedError.set(null);

          return this.catalogApi.getProductById(productId).pipe(
            map(
              (product): ProductOutcome => ({
                ok: true,
                productId,
                product,
              }),
            ),
            catchError((err: unknown) => {
              const notFound = err instanceof ApiError && err.status === 404;
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to load product details right now.';
              return of<ProductOutcome>({
                ok: false,
                productId,
                notFound,
                message,
              });
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((outcome) => {
        if (outcome.productId !== this._productId()) {
          return;
        }
        if (!outcome.ok) {
          this._productStatus.set(outcome.notFound ? 'not-found' : 'error');
          this._productError.set(outcome.message);
          return;
        }

        this._product.set(outcome.product);
        this._productStatus.set('loaded');

        const active =
          !outcome.product.status || outcome.product.status.toUpperCase() === 'ACTIVE';
        if (active) {
          this.inventoryRequests$.next(outcome.product.id);
        }

        if (Number.isSafeInteger(outcome.product.categoryId) && outcome.product.categoryId > 0) {
          this.relatedRequests$.next({
            productId: outcome.product.id,
            categoryId: outcome.product.categoryId,
          });
        } else {
          this._relatedStatus.set('loaded');
          this._relatedProducts.set([]);
        }
      });

    this.inventoryRequests$
      .pipe(
        switchMap((productId) => {
          this._inventoryStatus.set('loading');
          this._inventoryError.set(null);
          this._availabilityCheckStatus.set('idle');
          this._availabilityCheckPassed.set(null);
          this._availabilityCheckError.set(null);

          return forkJoin({
            inventory: this.inventoryApi.getInventoryByProductId(productId),
            initialAvailable: this.inventoryApi.checkAvailability(productId, 1),
          }).pipe(
            map(
              ({ inventory, initialAvailable }): InventoryOutcome => ({
                ok: true,
                productId,
                inventory,
                initialAvailable,
              }),
            ),
            catchError((err: unknown) => {
              const notFound = err instanceof ApiError && err.status === 404;
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Live inventory service is temporarily unreachable.';
              return of<InventoryOutcome>({
                ok: false,
                productId,
                notFound,
                message,
              });
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((outcome) => {
        if (outcome.productId !== this._productId()) {
          return;
        }
        if (!outcome.ok) {
          this._inventory.set(null);
          this._inventoryStatus.set(outcome.notFound ? 'not-found' : 'error');
          this._inventoryError.set(outcome.message);
          return;
        }

        this._inventory.set(outcome.inventory);
        this._inventoryStatus.set('loaded');
        this._availabilityCheckStatus.set('verified');
        this._availabilityCheckPassed.set(
          outcome.inventory.availableQuantity > 0 ? outcome.initialAvailable : false,
        );
      });

    this.quantityRequests$
      .pipe(
        switchMap(({ productId, quantity }) => {
          this._availabilityCheckStatus.set('checking');
          this._availabilityCheckError.set(null);

          return this.inventoryApi.checkAvailability(productId, quantity).pipe(
            map(
              (sufficient): QuantityCheckOutcome => ({
                ok: true,
                productId,
                quantity,
                sufficient,
              }),
            ),
            catchError((err: unknown) => {
              const message =
                err instanceof ApiError
                  ? err.message
                  : 'Unable to verify quantity availability right now.';
              return of<QuantityCheckOutcome>({
                ok: false,
                productId,
                quantity,
                message,
              });
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((outcome) => {
        if (outcome.productId !== this._productId() || outcome.quantity !== this._quantity()) {
          return;
        }
        if (!outcome.ok) {
          this._availabilityCheckStatus.set('error');
          this._availabilityCheckPassed.set(null);
          this._availabilityCheckError.set(outcome.message);
          return;
        }

        this._availabilityCheckStatus.set('verified');
        this._availabilityCheckPassed.set(outcome.sufficient);
      });

    this.relatedRequests$
      .pipe(
        switchMap(({ productId, categoryId }) => {
          this._relatedStatus.set('loading');
          this._relatedError.set(null);

          return this.catalogApi
            .getFilteredProducts({
              categoryId,
              page: 0,
              size: 5,
              sortBy: 'rating',
              sortDir: 'desc',
            })
            .pipe(
              map((page): RelatedOutcome => {
                const seen = new Set<number>();
                const filtered: ProductDto[] = [];
                for (const item of page.content) {
                  if (
                    item.id === productId ||
                    seen.has(item.id) ||
                    (item.status && item.status.toUpperCase() !== 'ACTIVE')
                  ) {
                    continue;
                  }
                  seen.add(item.id);
                  filtered.push(item);
                  if (filtered.length >= 4) {
                    break;
                  }
                }
                return { ok: true, productId, items: filtered };
              }),
              catchError((err: unknown) => {
                const message =
                  err instanceof ApiError
                    ? err.message
                    : 'Related products could not be loaded right now.';
                return of<RelatedOutcome>({
                  ok: false,
                  productId,
                  message,
                });
              }),
            );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((outcome) => {
        if (outcome.productId !== this._productId()) {
          return;
        }
        if (!outcome.ok) {
          this._relatedStatus.set('error');
          this._relatedError.set(outcome.message);
          return;
        }
        this._relatedProducts.set(outcome.items);
        this._relatedStatus.set('loaded');
      });
  }

  loadByRouteId(rawId: string | null | undefined): void {
    const parsedId = parseValidProductId(rawId);
    if (parsedId === null) {
      this._productId.set(null);
      this._productStatus.set('invalid-id');
      this._product.set(null);
      this._productError.set('The requested product identifier is invalid.');
      this._inventoryStatus.set('idle');
      this._inventory.set(null);
      this._inventoryError.set(null);
      this._quantity.set(1);
      this._quantityValidationError.set(null);
      this._availabilityCheckStatus.set('idle');
      this._availabilityCheckPassed.set(null);
      this._availabilityCheckError.set(null);
      this._relatedStatus.set('idle');
      this._relatedProducts.set([]);
      this._relatedError.set(null);
      return;
    }

    this._productId.set(parsedId);
    this.productRequests$.next(parsedId);
  }

  retryProduct(): void {
    const id = this._productId();
    if (id !== null) {
      this.productRequests$.next(id);
    }
  }

  retryInventory(): void {
    const id = this._productId();
    if (id === null || !this.isProductActive()) {
      return;
    }
    this.inventoryRequests$.next(id);
  }

  retryRelated(): void {
    const product = this._product();
    if (!product || product.categoryId <= 0) {
      return;
    }
    this.relatedRequests$.next({
      productId: product.id,
      categoryId: product.categoryId,
    });
  }

  setQuantityValidationError(error: string | null): void {
    this._quantityValidationError.set(error);
  }

  selectQuantity(nextQuantity: number): void {
    const productId = this._productId();
    if (productId === null || !this.isProductActive()) {
      return;
    }

    if (!Number.isSafeInteger(nextQuantity) || nextQuantity < 1) {
      this._quantityValidationError.set('Quantity must be a whole number of at least 1.');
      return;
    }
    if (nextQuantity > JAVA_MAX_INT) {
      this._quantityValidationError.set('Requested quantity is outside valid order limits.');
      return;
    }

    this._quantityValidationError.set(null);
    this._quantity.set(nextQuantity);

    const inv = this._inventory();
    if (!inv || inv.availableQuantity <= 0 || this._inventoryStatus() !== 'loaded') {
      return;
    }

    if (nextQuantity > inv.availableQuantity) {
      this._availabilityCheckStatus.set('verified');
      this._availabilityCheckPassed.set(false);
      this._availabilityCheckError.set(null);
      return;
    }

    this.quantityRequests$.next({ productId, quantity: nextQuantity });
  }
}
