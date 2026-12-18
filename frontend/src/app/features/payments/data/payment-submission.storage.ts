import { inject, Injectable } from '@angular/core';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { isSupportedPaymentMethod } from './payment.model';
import {
  FrozenPaymentAttempt,
  PaymentAttemptPersistenceState,
  PaymentUnresolvedMarker,
} from './payment-submission.model';

const PAYMENT_SUBMISSION_STORAGE_KEY = 'brevik.payment.submission.v1';
const PAYMENT_UNRESOLVED_MARKER_KEY = 'brevik.payment.unresolved.v1';
export const PAYMENT_SUBMISSION_TTL_MS = 30 * 60 * 1000;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const VALID_PERSISTENCE_STATES = new Set<PaymentAttemptPersistenceState>([
  'submitting',
  'outcome-unconfirmed',
  'sync-pending',
  'existing-in-progress',
  'conflict',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Customer- and order-scoped `sessionStorage` persistence for active or unconfirmed
 * payment submissions (`brevik.payment.submission.v1`).
 * Never persists JWTs, internal secrets, shipping addresses, or banking credentials.
 * If recovery data becomes corrupted or lost mid-attempt, writes a non-sensitive
 * `brevik.payment.unresolved.v1` marker so automatic duplicate charges remain blocked.
 */
@Injectable({ providedIn: 'root' })
export class PaymentSubmissionStorage {
  private readonly storage = inject(SafeStorage);

  saveAttempt(attempt: FrozenPaymentAttempt): boolean {
    if (!this.isValidAttemptSchema(attempt, attempt.customerId, attempt.orderId)) {
      return false;
    }
    const normalized: FrozenPaymentAttempt = {
      ...attempt,
      expiresAt:
        typeof attempt.expiresAt === 'number' && Number.isFinite(attempt.expiresAt)
          ? attempt.expiresAt
          : Date.now() + PAYMENT_SUBMISSION_TTL_MS,
    };
    try {
      return this.storage.setItem(PAYMENT_SUBMISSION_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      return false;
    }
  }

  loadAttempt(expectedCustomerId: number, expectedOrderId: number): FrozenPaymentAttempt | null {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(expectedOrderId)) {
      return null;
    }
    const raw = this.storage.getItem(PAYMENT_SUBMISSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.saveUnresolvedMarker({
        version: 1,
        customerId: expectedCustomerId,
        orderId: expectedOrderId,
        recordedAt: Date.now(),
      });
      this.clearAttempt();
      return null;
    }

    if (!parsed || typeof parsed !== 'object') {
      this.saveUnresolvedMarker({
        version: 1,
        customerId: expectedCustomerId,
        orderId: expectedOrderId,
        recordedAt: Date.now(),
      });
      this.clearAttempt();
      return null;
    }

    const candidate = parsed as Partial<FrozenPaymentAttempt>;
    // Strictly isolate recovery data by authenticated customer session.
    if (candidate.customerId !== expectedCustomerId) {
      return null;
    }
    // Keep recovery data scoped to its original order without exposing across orders.
    if (candidate.orderId !== expectedOrderId) {
      return null;
    }

    if (!this.isValidAttemptSchema(parsed, expectedCustomerId, expectedOrderId)) {
      this.saveUnresolvedMarker({
        version: 1,
        customerId: expectedCustomerId,
        orderId: expectedOrderId,
        recordedAt: Date.now(),
      });
      this.clearAttempt();
      return null;
    }

    if (typeof parsed.expiresAt === 'number' && parsed.expiresAt <= Date.now()) {
      this.saveUnresolvedMarker({
        version: 1,
        customerId: expectedCustomerId,
        orderId: expectedOrderId,
        recordedAt: Date.now(),
      });
      this.clearAttempt();
      return null;
    }

    return parsed;
  }

  clearAttempt(): void {
    this.storage.removeItem(PAYMENT_SUBMISSION_STORAGE_KEY);
  }

  clearForCustomerSession(): void {
    this.storage.removeItem(PAYMENT_SUBMISSION_STORAGE_KEY);
    this.storage.removeItem(PAYMENT_UNRESOLVED_MARKER_KEY);
  }

  saveUnresolvedMarker(marker: PaymentUnresolvedMarker): boolean {
    if (!this.isValidMarkerSchema(marker, marker.customerId, marker.orderId)) {
      return false;
    }
    try {
      return this.storage.setItem(PAYMENT_UNRESOLVED_MARKER_KEY, JSON.stringify(marker));
    } catch {
      return false;
    }
  }

  loadUnresolvedMarker(
    expectedCustomerId: number,
    expectedOrderId: number,
  ): PaymentUnresolvedMarker | null {
    if (!isPositiveSafeInt(expectedCustomerId) || !isPositiveSafeInt(expectedOrderId)) {
      return null;
    }
    const raw = this.storage.getItem(PAYMENT_UNRESOLVED_MARKER_KEY);
    if (!raw) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.clearUnresolvedMarker();
      return null;
    }

    if (!parsed || typeof parsed !== 'object') {
      this.clearUnresolvedMarker();
      return null;
    }

    const candidate = parsed as Partial<PaymentUnresolvedMarker>;
    if (candidate.customerId !== expectedCustomerId || candidate.orderId !== expectedOrderId) {
      return null;
    }
    if (!this.isValidMarkerSchema(parsed, expectedCustomerId, expectedOrderId)) {
      this.clearUnresolvedMarker();
      return null;
    }
    return parsed;
  }

  clearUnresolvedMarker(): void {
    this.storage.removeItem(PAYMENT_UNRESOLVED_MARKER_KEY);
  }

  private isValidAttemptSchema(
    value: unknown,
    expectedCustomerId: number,
    expectedOrderId: number,
  ): value is FrozenPaymentAttempt {
    if (!value || typeof value !== 'object') {
      return false;
    }
    const v = value as Partial<FrozenPaymentAttempt>;
    if (v.version !== 1) {
      return false;
    }
    if (
      !isPositiveSafeInt(v.customerId) ||
      v.customerId !== expectedCustomerId ||
      !isPositiveSafeInt(v.orderId) ||
      v.orderId !== expectedOrderId
    ) {
      return false;
    }
    if (typeof v.orderNumber !== 'string' || !v.orderNumber.trim()) {
      return false;
    }
    if (!isSupportedPaymentMethod(v.method)) {
      return false;
    }
    if (
      typeof v.idempotencyKey !== 'string' ||
      v.idempotencyKey.trim().length < 8 ||
      v.idempotencyKey.trim().length > MAX_IDEMPOTENCY_KEY_LENGTH
    ) {
      return false;
    }
    if (
      typeof v.attemptState !== 'string' ||
      !VALID_PERSISTENCE_STATES.has(v.attemptState as PaymentAttemptPersistenceState)
    ) {
      return false;
    }
    if (
      typeof v.createdAt !== 'number' ||
      !Number.isFinite(v.createdAt) ||
      typeof v.updatedAt !== 'number' ||
      !Number.isFinite(v.updatedAt) ||
      (v.expiresAt !== undefined &&
        (typeof v.expiresAt !== 'number' || !Number.isFinite(v.expiresAt)))
    ) {
      return false;
    }
    if (!v.request || typeof v.request !== 'object') {
      return false;
    }
    const req = v.request;
    if (
      req.orderId !== expectedOrderId ||
      req.currency !== 'INR' ||
      req.paymentMethod !== v.method ||
      typeof req.amount !== 'number' ||
      !Number.isFinite(req.amount) ||
      req.amount <= 0
    ) {
      return false;
    }
    return true;
  }

  private isValidMarkerSchema(
    value: unknown,
    expectedCustomerId: number,
    expectedOrderId: number,
  ): value is PaymentUnresolvedMarker {
    if (!value || typeof value !== 'object') {
      return false;
    }
    const m = value as Partial<PaymentUnresolvedMarker>;
    return (
      m.version === 1 &&
      isPositiveSafeInt(m.customerId) &&
      m.customerId === expectedCustomerId &&
      isPositiveSafeInt(m.orderId) &&
      m.orderId === expectedOrderId &&
      typeof m.recordedAt === 'number' &&
      Number.isFinite(m.recordedAt)
    );
  }
}
