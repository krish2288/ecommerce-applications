export const CHECKOUT_MAX_ITEM_QUANTITY = 1000;
export const SHIPPING_ADDRESS_MAX_LENGTH = 500;
export const CHECKOUT_TAX_RATE_PERCENT = 18;
export const CHECKOUT_FREE_SHIPPING_THRESHOLD = 1999;
export const CHECKOUT_STANDARD_SHIPPING_FEE = 99;

export type CheckoutSourceMode = 'cart' | 'buyNow';

export type CheckoutRouteIntent =
  | { readonly mode: 'cart' }
  | { readonly mode: 'buyNow'; readonly productId: number; readonly quantity: number }
  | { readonly mode: 'invalid'; readonly reason: string };

export type CheckoutResolutionStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'empty-cart'
  | 'invalid-route'
  | 'unavailable'
  | 'error';

export type CheckoutItemIssueKind =
  | 'none'
  | 'not-found'
  | 'inactive'
  | 'insufficient-stock'
  | 'inventory-unavailable'
  | 'service-error';

export interface CheckoutLineItem {
  readonly productId: number;
  readonly sku: string;
  readonly name: string;
  readonly categoryId?: number | null;
  readonly categoryName?: string | null;
  readonly imageUrl: string | null;
  readonly expectedUnitPrice: number | null;
  readonly currentUnitPrice: number;
  readonly quantity: number;
  readonly lineSubtotal: number;
  readonly priceChanged: boolean;
  readonly availableQuantity: number | null;
  readonly stockSufficient: boolean;
  readonly issueKind: CheckoutItemIssueKind;
  readonly issueMessage: string | null;
}

export interface CheckoutPricingEstimate {
  readonly totalItems: number;
  readonly itemsSubtotal: number;
  readonly estimatedShipping: number;
  readonly estimatedTax: number;
  readonly estimatedTotal: number;
  readonly qualifiesFreeShipping: boolean;
}

export interface ShippingAddressFormValue {
  readonly fullName: string;
  readonly phone: string;
  readonly addressLine1: string;
  readonly addressLine2: string;
  readonly city: string;
  readonly stateRegion: string;
  readonly postalCode: string;
  readonly country: string;
}

export interface CheckoutDraftMetadata {
  readonly version: 1;
  readonly customerId: number;
  readonly mode: CheckoutSourceMode;
  readonly productId: number | null;
  readonly quantity: number | null;
  readonly expiresAt: number;
}

export type CheckoutOrderSubmissionIntent =
  | {
      readonly mode: 'cart';
      readonly shippingAddress: string;
    }
  | {
      readonly mode: 'buyNow';
      readonly shippingAddress: string;
      readonly items: readonly [{ readonly productId: number; readonly quantity: number }];
    };
