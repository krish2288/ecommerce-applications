import { inject, Injectable } from '@angular/core';
import { map, Observable, throwError } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import {
  AddCartItemRequest,
  CART_MAX_ITEM_QUANTITY,
  CartDto,
  CartItemDto,
  UpdateCartItemRequest,
} from './cart.model';

function isValidProductId(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

function isValidQuantity(value: number, min: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= CART_MAX_ITEM_QUANTITY;
}

function normalizeCartItem(raw: CartItemDto): CartItemDto {
  const quantity = Math.max(0, Math.trunc(Number(raw.quantity ?? 0)));
  const unitPrice = Number.isFinite(Number(raw.unitPrice)) ? Number(raw.unitPrice) : 0;
  const subtotal = Number.isFinite(Number(raw.subtotal)) ? Number(raw.subtotal) : unitPrice * quantity;
  return {
    id: Number(raw.id),
    productId: Number(raw.productId),
    productName: String(raw.productName ?? 'Product').trim() || 'Product',
    productSku: raw.productSku?.trim() || null,
    unitPrice,
    quantity,
    subtotal,
    imageUrl: raw.imageUrl?.trim() || null,
  };
}

export function normalizeCartDto(raw: CartDto | null | undefined): CartDto | null {
  if (!raw) {
    return null;
  }
  const items = Array.isArray(raw.items) ? raw.items.map(normalizeCartItem) : [];
  const totalItems = Number.isFinite(Number(raw.totalItems))
    ? Math.max(0, Math.trunc(Number(raw.totalItems)))
    : items.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = Number.isFinite(Number(raw.subtotal))
    ? Number(raw.subtotal)
    : items.reduce((sum, item) => sum + item.subtotal, 0);

  const normalizedCurrency =
    typeof raw.currency === 'string' && raw.currency.trim().length > 0
      ? raw.currency.trim().toUpperCase()
      : 'INR';

  return {
    id: raw.id === null || raw.id === undefined ? null : Number(raw.id),
    customerId: Number(raw.customerId),
    currency: normalizedCurrency,
    items,
    subtotal,
    totalItems,
  };
}

/**
 * Typed Gateway-bound shopping cart API service (`GET/POST/PUT/DELETE /api/cart/**`).
 * Relies strictly on verified backend JWT identity (never sends customer IDs or client prices)
 * and performs zero automatic mutation retries because backend cart writes are non-idempotent.
 */
@Injectable({ providedIn: 'root' })
export class CartApiService {
  private readonly api = inject(ApiClient);

  getCart(): Observable<CartDto | null> {
    return this.api.get<CartDto>('/cart').pipe(map((res) => normalizeCartDto(res.data)));
  }

  addItem(productId: number, quantity: number): Observable<CartDto> {
    if (!isValidProductId(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }
    if (!isValidQuantity(quantity, 1)) {
      return throwError(
        () => new Error(`Quantity must be a whole number between 1 and ${CART_MAX_ITEM_QUANTITY}.`),
      );
    }

    const body: AddCartItemRequest = { productId, quantity };
    return this.api.post<CartDto>('/cart/items', body).pipe(
      map((res) => {
        const normalized = normalizeCartDto(res.data);
        if (!normalized) {
          throw new Error('Cart response did not contain updated bag details.');
        }
        return normalized;
      }),
    );
  }

  updateItem(productId: number, quantity: number): Observable<CartDto> {
    if (!isValidProductId(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }
    if (!isValidQuantity(quantity, 0)) {
      return throwError(
        () => new Error(`Quantity must be a whole number between 0 and ${CART_MAX_ITEM_QUANTITY}.`),
      );
    }

    const body: UpdateCartItemRequest = { quantity };
    return this.api.put<CartDto>(`/cart/items/${productId}`, body).pipe(
      map((res) => {
        const normalized = normalizeCartDto(res.data);
        if (!normalized) {
          throw new Error('Cart response did not contain updated bag details.');
        }
        return normalized;
      }),
    );
  }

  removeItem(productId: number): Observable<CartDto> {
    if (!isValidProductId(productId)) {
      return throwError(() => new Error('Product ID must be a positive integer.'));
    }

    return this.api.delete<CartDto>(`/cart/items/${productId}`).pipe(
      map((res) => {
        const normalized = normalizeCartDto(res.data);
        if (!normalized) {
          throw new Error('Cart response did not contain updated bag details.');
        }
        return normalized;
      }),
    );
  }

  clearCart(): Observable<void> {
    return this.api.delete<void>('/cart').pipe(map(() => undefined));
  }
}
