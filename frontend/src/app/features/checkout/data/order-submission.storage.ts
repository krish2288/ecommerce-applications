import { inject, Injectable } from '@angular/core';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { SHIPPING_ADDRESS_MAX_LENGTH, CHECKOUT_MAX_ITEM_QUANTITY } from './checkout.model';
import {
  AttemptPersistenceState,
  FrozenOrderSubmissionAttempt,
} from './order-submission.model';

const ORDER_SUBMISSION_STORAGE_KEY = 'brevik.order.submission.v1';
const SUBMISSION_TTL_MS = 30 * 60 * 1000;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const VALID_ATTEMPT_STATES = new Set<AttemptPersistenceState>([
  'submitting',
  'outcome-unknown',
  'order-created',
  'conflict',
  'cancelled',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Narrowly scoped `sessionStorage` recovery store for active or unresolved order submissions.
 * Retains only the frozen payload, idempotency key, reviewed totals, and known order link
 * needed for exact-payload refresh recovery (`customerId`-scoped, 30-minute TTL).
 * Never persists JWT copies or payment credentials and always wipes on clear/logout.
 */
@Injectable({ providedIn: 'root' })
export class OrderSubmissionStorage {
  private readonly storage = inject(SafeStorage);

  saveAttempt(attempt: FrozenOrderSubmissionAttempt, now = Date.now()): boolean {
    if (!this.isValidAttemptShape(attempt, attempt.customerId, now - 1)) {
      return false;
    }

    try {
      return this.storage.setItem(ORDER_SUBMISSION_STORAGE_KEY, JSON.stringify(attempt));
    } catch {
      return false;
    }
  }

  loadValidAttempt(
    expectedCustomerId: number,
    now = Date.now(),
  ): FrozenOrderSubmissionAttempt | null {
    if (!isPositiveSafeInt(expectedCustomerId)) {
      return null;
    }

    const raw = this.storage.getItem(ORDER_SUBMISSION_STORAGE_KEY);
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

    if (!this.isValidAttemptShape(parsed, expectedCustomerId, now)) {
      this.clear();
      return null;
    }

    return parsed;
  }

  clear(): void {
    this.storage.removeItem(ORDER_SUBMISSION_STORAGE_KEY);
  }

  computeExpirationTimestamp(now = Date.now()): number {
    return now + SUBMISSION_TTL_MS;
  }

  private isValidAttemptShape(
    value: unknown,
    expectedCustomerId: number,
    now: number,
  ): value is FrozenOrderSubmissionAttempt {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }

    const rec = value as Record<string, unknown>;
    if (
      rec['version'] !== 1 ||
      rec['customerId'] !== expectedCustomerId ||
      (rec['sourceMode'] !== 'cart' && rec['sourceMode'] !== 'buyNow') ||
      typeof rec['idempotencyKey'] !== 'string' ||
      rec['idempotencyKey'].trim().length === 0 ||
      rec['idempotencyKey'].length > MAX_IDEMPOTENCY_KEY_LENGTH ||
      typeof rec['createdAt'] !== 'number' ||
      !Number.isFinite(rec['createdAt']) ||
      typeof rec['expiresAt'] !== 'number' ||
      !Number.isFinite(rec['expiresAt']) ||
      rec['expiresAt'] <= now ||
      typeof rec['attemptState'] !== 'string' ||
      !VALID_ATTEMPT_STATES.has(rec['attemptState'] as AttemptPersistenceState)
    ) {
      return false;
    }

    const orderId = rec['orderId'];
    if (orderId !== null && !isPositiveSafeInt(orderId)) {
      return false;
    }
    const orderNumber = rec['orderNumber'];
    if (orderNumber !== null && typeof orderNumber !== 'string') {
      return false;
    }
    const failureMessage = rec['failureMessage'];
    if (failureMessage !== null && typeof failureMessage !== 'string') {
      return false;
    }

    // Validate exact frozen request payload
    const payload = rec['requestPayload'];
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return false;
    }
    const reqRec = payload as Record<string, unknown>;
    if (
      typeof reqRec['shippingAddress'] !== 'string' ||
      reqRec['shippingAddress'].trim().length === 0 ||
      reqRec['shippingAddress'].length > SHIPPING_ADDRESS_MAX_LENGTH
    ) {
      return false;
    }

    const items = reqRec['items'];
    if (rec['sourceMode'] === 'buyNow') {
      if (!Array.isArray(items) || items.length === 0) {
        return false;
      }
    } else if (items !== undefined && items !== null) {
      return false;
    }

    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item !== 'object' || item === null) {
          return false;
        }
        const iRec = item as Record<string, unknown>;
        if (
          !isPositiveSafeInt(iRec['productId']) ||
          !isPositiveSafeInt(iRec['quantity']) ||
          iRec['quantity'] > CHECKOUT_MAX_ITEM_QUANTITY
        ) {
          return false;
        }
      }
    }

    // Validate reviewed lines & integer-cent snapshot
    const reviewedLines = rec['reviewedLines'];
    if (!Array.isArray(reviewedLines) || reviewedLines.length === 0) {
      return false;
    }
    for (const line of reviewedLines) {
      if (typeof line !== 'object' || line === null) {
        return false;
      }
      const lRec = line as Record<string, unknown>;
      if (
        !isPositiveSafeInt(lRec['productId']) ||
        typeof lRec['sku'] !== 'string' ||
        typeof lRec['name'] !== 'string' ||
        !isPositiveSafeInt(lRec['quantity']) ||
        lRec['quantity'] > CHECKOUT_MAX_ITEM_QUANTITY ||
        !isNonNegativeSafeInt(lRec['unitPriceCents'])
      ) {
        return false;
      }
    }

    const estimate = rec['reviewedEstimateCents'];
    if (typeof estimate !== 'object' || estimate === null || Array.isArray(estimate)) {
      return false;
    }
    const eRec = estimate as Record<string, unknown>;
    if (
      !isPositiveSafeInt(eRec['totalItems']) ||
      !isNonNegativeSafeInt(eRec['itemsSubtotalCents']) ||
      !isNonNegativeSafeInt(eRec['shippingCents']) ||
      !isNonNegativeSafeInt(eRec['taxCents']) ||
      !isPositiveSafeInt(eRec['finalAmountCents'])
    ) {
      return false;
    }

    return true;
  }
}
