import { inject, Injectable } from '@angular/core';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { SHIPPING_ADDRESS_MAX_LENGTH, CHECKOUT_MAX_ITEM_QUANTITY } from './checkout.model';
import {
  AttemptPersistenceState,
  FrozenOrderSubmissionAttempt,
  OrderReviewComparisonRecord,
  UnresolvedOutcomeMarker,
} from './order-submission.model';

const ORDER_SUBMISSION_STORAGE_KEY = 'brevik.order.submission.v1';
const ORDER_UNRESOLVED_NOTICE_KEY = 'brevik.order.unresolved.notice.v1';
const ORDER_COMPARISON_STORAGE_KEY = 'brevik.order.comparison.v1';
const SUBMISSION_TTL_MS = 30 * 60 * 1000;
const COMPARISON_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_COMPARISON_RECORDS = 10;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const VALID_ATTEMPT_STATES = new Set<AttemptPersistenceState>([
  'submitting',
  'outcome-unknown',
  'order-created',
  'conflict',
  'cancelled',
]);

const AMBIGUOUS_ATTEMPT_STATES = new Set<AttemptPersistenceState>([
  'submitting',
  'outcome-unknown',
  'conflict',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Narrowly scoped `sessionStorage` recovery store for active or unresolved order submissions.
 * Retains only the frozen payload, idempotency key, reviewed totals, and non-PII comparison
 * snapshots needed for exact-payload refresh recovery (`customerId`-scoped, 30-minute PII TTL).
 * When an unresolved attempt expires, shipping details & keys are wiped while retaining a
 * non-PII marker (`brevik.order.unresolved.notice.v1`) so duplicates are never silently authorized.
 */
@Injectable({ providedIn: 'root' })
export class OrderSubmissionStorage {
  private readonly storage = inject(SafeStorage);

  saveAttempt(attempt: FrozenOrderSubmissionAttempt, now = Date.now()): boolean {
    if (!this.hasValidAttemptSchema(attempt, attempt.customerId) || attempt.expiresAt <= now) {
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

    if (!this.hasValidAttemptSchema(parsed, expectedCustomerId)) {
      this.clear();
      return null;
    }

    if (parsed.expiresAt <= now) {
      if (AMBIGUOUS_ATTEMPT_STATES.has(parsed.attemptState)) {
        this.saveUnresolvedOutcomeMarker({
          version: 1,
          customerId: parsed.customerId,
          sourceMode: parsed.sourceMode,
          itemCount: parsed.reviewedEstimateCents.totalItems,
          finalAmountCents: parsed.reviewedEstimateCents.finalAmountCents,
          createdAt: parsed.createdAt,
          expiredAt: now,
        });
      }
      this.clear();
      return null;
    }

    return parsed;
  }

  saveUnresolvedOutcomeMarker(marker: UnresolvedOutcomeMarker): boolean {
    if (!this.isValidMarkerShape(marker, marker.customerId)) {
      return false;
    }
    try {
      return this.storage.setItem(ORDER_UNRESOLVED_NOTICE_KEY, JSON.stringify(marker));
    } catch {
      return false;
    }
  }

  loadUnresolvedOutcomeMarker(expectedCustomerId: number): UnresolvedOutcomeMarker | null {
    if (!isPositiveSafeInt(expectedCustomerId)) {
      return null;
    }
    const raw = this.storage.getItem(ORDER_UNRESOLVED_NOTICE_KEY);
    if (!raw) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.clearUnresolvedOutcomeMarker();
      return null;
    }
    if (!this.isValidMarkerShape(parsed, expectedCustomerId)) {
      this.clearUnresolvedOutcomeMarker();
      return null;
    }
    return parsed;
  }

  clearUnresolvedOutcomeMarker(): void {
    this.storage.removeItem(ORDER_UNRESOLVED_NOTICE_KEY);
  }

  saveOrderComparison(record: OrderReviewComparisonRecord, now = Date.now()): boolean {
    if (!this.isValidComparisonRecord(record, record.customerId, now - 1)) {
      return false;
    }
    const existing = this.loadComparisonList(record.customerId, now).filter(
      (item) => item.orderId !== record.orderId,
    );
    const updated = [record, ...existing].slice(0, MAX_COMPARISON_RECORDS);
    try {
      return this.storage.setItem(ORDER_COMPARISON_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      return false;
    }
  }

  loadOrderComparison(
    expectedCustomerId: number,
    orderId: number,
    now = Date.now(),
  ): OrderReviewComparisonRecord | null {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(orderId)) {
      return null;
    }
    return (
      this.loadComparisonList(expectedCustomerId, now).find((entry) => entry.orderId === orderId) ??
      null
    );
  }

  removeOrderComparison(expectedCustomerId: number, orderId: number, now = Date.now()): void {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(orderId)) {
      return;
    }
    const filtered = this.loadComparisonList(expectedCustomerId, now).filter(
      (entry) => entry.orderId !== orderId,
    );
    if (filtered.length === 0) {
      this.storage.removeItem(ORDER_COMPARISON_STORAGE_KEY);
      return;
    }
    try {
      this.storage.setItem(ORDER_COMPARISON_STORAGE_KEY, JSON.stringify(filtered));
    } catch {
      // Ignore secondary storage errors during cleanup
    }
  }

  clear(): void {
    this.storage.removeItem(ORDER_SUBMISSION_STORAGE_KEY);
  }

  clearAll(): void {
    this.storage.removeItem(ORDER_SUBMISSION_STORAGE_KEY);
    this.storage.removeItem(ORDER_UNRESOLVED_NOTICE_KEY);
    this.storage.removeItem(ORDER_COMPARISON_STORAGE_KEY);
  }

  computeExpirationTimestamp(now = Date.now()): number {
    return now + SUBMISSION_TTL_MS;
  }

  computeComparisonExpirationTimestamp(now = Date.now()): number {
    return now + COMPARISON_TTL_MS;
  }

  private loadComparisonList(
    expectedCustomerId: number,
    now: number,
  ): OrderReviewComparisonRecord[] {
    const raw = this.storage.getItem(ORDER_COMPARISON_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.storage.removeItem(ORDER_COMPARISON_STORAGE_KEY);
      return [];
    }
    if (!Array.isArray(parsed)) {
      this.storage.removeItem(ORDER_COMPARISON_STORAGE_KEY);
      return [];
    }
    const valid = parsed.filter((item): item is OrderReviewComparisonRecord =>
      this.isValidComparisonRecord(item, expectedCustomerId, now),
    );
    if (valid.length !== parsed.length) {
      if (valid.length === 0) {
        this.storage.removeItem(ORDER_COMPARISON_STORAGE_KEY);
      } else {
        this.storage.setItem(ORDER_COMPARISON_STORAGE_KEY, JSON.stringify(valid));
      }
    }
    return valid;
  }

  private hasValidAttemptSchema(
    value: unknown,
    expectedCustomerId: number,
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

    if (!this.isValidReviewedLines(rec['reviewedLines'], false)) {
      return false;
    }
    if (!this.isValidTotalsSnapshot(rec['reviewedEstimateCents'])) {
      return false;
    }

    return true;
  }

  private isValidMarkerShape(
    value: unknown,
    expectedCustomerId: number,
  ): value is UnresolvedOutcomeMarker {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const rec = value as Record<string, unknown>;
    return (
      rec['version'] === 1 &&
      rec['customerId'] === expectedCustomerId &&
      (rec['sourceMode'] === 'cart' || rec['sourceMode'] === 'buyNow') &&
      isPositiveSafeInt(rec['itemCount']) &&
      isPositiveSafeInt(rec['finalAmountCents']) &&
      typeof rec['createdAt'] === 'number' &&
      Number.isFinite(rec['createdAt']) &&
      typeof rec['expiredAt'] === 'number' &&
      Number.isFinite(rec['expiredAt'])
    );
  }

  private isValidComparisonRecord(
    value: unknown,
    expectedCustomerId: number,
    now: number,
  ): value is OrderReviewComparisonRecord {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const rec = value as Record<string, unknown>;
    if (
      rec['version'] !== 1 ||
      rec['customerId'] !== expectedCustomerId ||
      !isPositiveSafeInt(rec['orderId']) ||
      typeof rec['orderNumber'] !== 'string' ||
      rec['orderNumber'].trim().length === 0 ||
      typeof rec['baselineMissing'] !== 'boolean' ||
      typeof rec['amountChangeAcknowledged'] !== 'boolean' ||
      typeof rec['baselineReviewConfirmed'] !== 'boolean' ||
      typeof rec['itemSignature'] !== 'string' ||
      typeof rec['createdAt'] !== 'number' ||
      !Number.isFinite(rec['createdAt']) ||
      typeof rec['expiresAt'] !== 'number' ||
      !Number.isFinite(rec['expiresAt']) ||
      rec['expiresAt'] <= now
    ) {
      return false;
    }
    const ackCents = rec['acknowledgedFinalCents'];
    if (ackCents !== null && !isPositiveSafeInt(ackCents)) {
      return false;
    }
    if (rec['baselineMissing']) {
      if (rec['reviewedEstimateCents'] !== null) {
        return false;
      }
      if (!this.isValidReviewedLines(rec['reviewedLines'], true)) {
        return false;
      }
    } else {
      if (!this.isValidReviewedLines(rec['reviewedLines'], false)) {
        return false;
      }
      if (!this.isValidTotalsSnapshot(rec['reviewedEstimateCents'])) {
        return false;
      }
    }
    return true;
  }

  private isValidReviewedLines(value: unknown, allowEmpty: boolean): boolean {
    if (!Array.isArray(value)) {
      return false;
    }
    if (!allowEmpty && value.length === 0) {
      return false;
    }
    for (const line of value) {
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
    return true;
  }

  private isValidTotalsSnapshot(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const eRec = value as Record<string, unknown>;
    return (
      isPositiveSafeInt(eRec['totalItems']) &&
      isNonNegativeSafeInt(eRec['itemsSubtotalCents']) &&
      isNonNegativeSafeInt(eRec['shippingCents']) &&
      isNonNegativeSafeInt(eRec['taxCents']) &&
      isPositiveSafeInt(eRec['finalAmountCents'])
    );
  }
}
