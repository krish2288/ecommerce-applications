import { resolveProductMedia } from '../../catalog/data/product.model';

export const CART_MAX_ITEM_QUANTITY = 1000;
export const STANDARD_SHIPPING_FEE = 99;
export const FREE_SHIPPING_THRESHOLD = 1999;

export interface CartItemDto {
  readonly id: number;
  readonly productId: number;
  readonly productName: string;
  readonly productSku: string | null;
  readonly unitPrice: number;
  readonly quantity: number;
  readonly subtotal: number;
  readonly imageUrl: string | null;
}

export interface CartDto {
  readonly id: number | null;
  readonly customerId: number;
  readonly currency?: string | null;
  readonly items: readonly CartItemDto[];
  readonly subtotal: number;
  readonly totalItems: number;
}

export interface AddCartItemRequest {
  readonly productId: number;
  readonly quantity: number;
}

export interface UpdateCartItemRequest {
  readonly quantity: number;
}

export type CartLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * Backward-compatible alias for earlier read-only preview references.
 */
export type CartPreviewStatus = CartLoadStatus;

export type CartMutationStatus = 'idle' | 'mutating' | 'error' | 'uncertain';

export type CartOperationKind = 'add' | 'update' | 'remove' | 'clear' | 'refresh';

export type CartMutationOutcome =
  | 'success'
  | 'rejected'
  | 'auth-required'
  | 'uncertain-reconciled'
  | 'uncertain-failed'
  | 'aborted-session';

export interface CartMutationResult {
  readonly ok: boolean;
  readonly outcome: CartMutationOutcome;
  readonly message: string;
  readonly errorCode: string | null;
  readonly cart?: CartDto;
}

/**
 * Reuses BREVIK's SKU-first media resolution safely for `CartItemDTO` records
 * without issuing per-item catalog lookups.
 */
export function resolveCartItemMedia(
  item: Pick<CartItemDto, 'productSku' | 'imageUrl'>,
): { readonly src: string; readonly isFallback: boolean } {
  return resolveProductMedia({
    sku: item.productSku ?? '',
    imageUrl: item.imageUrl,
  });
}
