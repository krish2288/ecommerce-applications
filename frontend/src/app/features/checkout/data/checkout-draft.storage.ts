import { inject, Injectable } from '@angular/core';
import { SafeStorage } from '../../../core/utils/safe-storage';
import {
  CHECKOUT_MAX_ITEM_QUANTITY,
  CheckoutDraftMetadata,
  CheckoutRouteIntent,
} from './checkout.model';

const CHECKOUT_DRAFT_KEY = 'brevik.checkout.prep.v1';
const DRAFT_TTL_MS = 30 * 60 * 1000;

/**
 * Stores strictly non-sensitive checkout preparation metadata (`mode`, `productId`, `quantity`)
 * in `sessionStorage`, scoped by `customerId` and TTL expiration.
 * Never persists addresses, phone numbers, prices, JWTs, or idempotency keys.
 */
@Injectable({ providedIn: 'root' })
export class CheckoutDraftStorage {
  private readonly storage = inject(SafeStorage);

  saveIntent(
    customerId: number,
    intent: Exclude<CheckoutRouteIntent, { readonly mode: 'invalid' }>,
    now = Date.now(),
  ): boolean {
    if (!Number.isSafeInteger(customerId) || customerId < 1) {
      return false;
    }

    const payload: CheckoutDraftMetadata =
      intent.mode === 'buyNow'
        ? {
            version: 1,
            customerId,
            mode: 'buyNow',
            productId: intent.productId,
            quantity: intent.quantity,
            expiresAt: now + DRAFT_TTL_MS,
          }
        : {
            version: 1,
            customerId,
            mode: 'cart',
            productId: null,
            quantity: null,
            expiresAt: now + DRAFT_TTL_MS,
          };

    try {
      return this.storage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify(payload));
    } catch {
      return false;
    }
  }

  loadValidDraft(expectedCustomerId: number, now = Date.now()): CheckoutDraftMetadata | null {
    if (!Number.isSafeInteger(expectedCustomerId) || expectedCustomerId < 1) {
      return null;
    }

    const raw = this.storage.getItem(CHECKOUT_DRAFT_KEY);
    if (!raw) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.clear();
      return null;
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      this.clear();
      return null;
    }

    const record = parsed as Record<string, unknown>;
    if (
      record['version'] !== 1 ||
      record['customerId'] !== expectedCustomerId ||
      typeof record['expiresAt'] !== 'number' ||
      !Number.isFinite(record['expiresAt']) ||
      record['expiresAt'] <= now
    ) {
      this.clear();
      return null;
    }

    const mode = record['mode'];
    if (mode === 'cart') {
      if (record['productId'] !== null || record['quantity'] !== null) {
        this.clear();
        return null;
      }
      return {
        version: 1,
        customerId: expectedCustomerId,
        mode: 'cart',
        productId: null,
        quantity: null,
        expiresAt: record['expiresAt'],
      };
    }

    if (mode === 'buyNow') {
      const productId = record['productId'];
      const quantity = record['quantity'];
      if (
        typeof productId !== 'number' ||
        !Number.isSafeInteger(productId) ||
        productId < 1 ||
        typeof quantity !== 'number' ||
        !Number.isSafeInteger(quantity) ||
        quantity < 1 ||
        quantity > CHECKOUT_MAX_ITEM_QUANTITY
      ) {
        this.clear();
        return null;
      }
      return {
        version: 1,
        customerId: expectedCustomerId,
        mode: 'buyNow',
        productId,
        quantity,
        expiresAt: record['expiresAt'],
      };
    }

    this.clear();
    return null;
  }

  clear(): void {
    this.storage.removeItem(CHECKOUT_DRAFT_KEY);
  }
}
