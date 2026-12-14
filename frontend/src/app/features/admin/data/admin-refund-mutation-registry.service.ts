import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { AuthStore } from '../../../core/auth/auth.store';
import { SafeStorage } from '../../../core/utils/safe-storage';
import {
  AdminRefundOperationLookupDto,
  isKnownPaymentRecordStatus,
  KnownPaymentRecordStatus,
  PaymentDto,
  PaymentRefundDto,
} from '../../payments/data/payment.model';
import { AdminRefundMode } from './admin-payment.model';

export const ADMIN_REFUND_UNRESOLVED_STORAGE_KEY = 'brevik.admin.payments.refund-unresolved.v1';
export const ADMIN_REFUND_UNRESOLVED_MAX_ENTRIES = 25;

export type PersistedRefundMutationState = 'in-flight' | 'ambiguous';

export type RefundMutationVerificationStatus =
  | 'pending'
  | 'verified-pending'
  | 'verified-failed'
  | 'verified-absent'
  | 'verification-failed';

export interface PersistedUnresolvedRefundMutation {
  readonly version: 1;
  readonly userId: number;
  readonly paymentId: number;
  readonly orderId: number;
  readonly mode: AdminRefundMode;
  readonly amountCents: number;
  readonly idempotencyKey: string;
  readonly priorStatus: KnownPaymentRecordStatus;
  readonly priorRefundedCents: number;
  readonly baselineRefundCount: number;
  readonly state: PersistedRefundMutationState;
  readonly updatedAtEpochMs: number;
}

interface PersistedRefundRegistryEnvelope {
  readonly version: 1;
  readonly entries: readonly PersistedUnresolvedRefundMutation[];
}

export interface UnresolvedRefundMutationRecord {
  readonly paymentId: number;
  readonly orderId: number;
  readonly mode: AdminRefundMode;
  readonly amountCents: number;
  readonly idempotencyKey: string;
  readonly priorStatus: KnownPaymentRecordStatus;
  readonly priorRefundedCents: number;
  readonly baselineRefundCount: number;
  readonly state: PersistedRefundMutationState;
  readonly updatedAtEpochMs: number;
  readonly timestampIso: string;
  readonly verificationStatus: RefundMutationVerificationStatus;
  readonly message: string;
}

export type BeginRefundStorageResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | 'unauthorized'
        | 'invalid-input'
        | 'corrupted'
        | 'already-unresolved'
        | 'registry-full'
        | 'storage-unavailable';
      readonly message: string;
    };

export interface ReconcileRefundAttemptOutcome {
  readonly cleared: boolean;
  readonly noticeKind: 'success' | 'info' | 'warning' | 'error';
  readonly message: string;
}

const VALID_PERSISTED_STATES = new Set<PersistedRefundMutationState>(['in-flight', 'ambiguous']);
const ALLOWED_ENVELOPE_KEYS = new Set(['version', 'entries']);
const ALLOWED_ENTRY_KEYS = new Set([
  'version',
  'userId',
  'paymentId',
  'orderId',
  'mode',
  'amountCents',
  'idempotencyKey',
  'priorStatus',
  'priorRefundedCents',
  'baselineRefundCount',
  'state',
  'updatedAtEpochMs',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function hasExactKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  return keys.length === allowed.size && keys.every((k) => allowed.has(k));
}

function toCents(amount: unknown): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return null;
  }
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function isValidEntry(value: unknown): value is PersistedUnresolvedRefundMutation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (!hasExactKeys(obj, ALLOWED_ENTRY_KEYS)) {
    return false;
  }
  const c = value as Partial<PersistedUnresolvedRefundMutation>;
  return (
    c.version === 1 &&
    isPositiveSafeInt(c.userId) &&
    isPositiveSafeInt(c.paymentId) &&
    isPositiveSafeInt(c.orderId) &&
    (c.mode === 'partial' || c.mode === 'full') &&
    isPositiveSafeInt(c.amountCents) &&
    typeof c.idempotencyKey === 'string' &&
    c.idempotencyKey.length >= 1 &&
    c.idempotencyKey.length <= 128 &&
    typeof c.priorStatus === 'string' &&
    isKnownPaymentRecordStatus(c.priorStatus) &&
    isNonNegativeSafeInt(c.priorRefundedCents) &&
    isNonNegativeSafeInt(c.baselineRefundCount) &&
    typeof c.state === 'string' &&
    VALID_PERSISTED_STATES.has(c.state) &&
    isPositiveSafeInt(c.updatedAtEpochMs)
  );
}

/**
 * Session-scoped write-ahead registry for admin refund mutations.
 * Persists strictly `{ version, userId, paymentId, orderId, mode, amountCents, idempotencyKey,
 * priorStatus, priorRefundedCents, baselineRefundCount, state, updatedAtEpochMs }`
 * with zero refund reasons, customer emails, or JWT credentials.
 */
@Injectable({ providedIn: 'root' })
export class AdminRefundMutationRegistry {
  private readonly authStore = inject(AuthStore);
  private readonly storage = inject(SafeStorage);

  private readonly _corrupted = signal(false);
  private readonly _records = signal<readonly UnresolvedRefundMutationRecord[]>([]);
  private activeUserId: number | null = null;

  readonly corrupted = this._corrupted.asReadonly();
  readonly records = this._records.asReadonly();
  readonly hasUnresolved = computed(() => this._records().length > 0);
  readonly blockedPaymentIds = computed(() => {
    const ids = new Set<number>();
    for (const r of this._records()) {
      ids.add(r.paymentId);
    }
    return ids;
  });

  constructor() {
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const isAdmin = this.authStore.isAdmin();
      const userId = this.authStore.user()?.userId ?? null;
      this.authStore.sessionEpoch();

      untracked(() => {
        if (!authenticated || !isAdmin || !isPositiveSafeInt(userId)) {
          this.activeUserId = null;
          this._records.set([]);
          this._corrupted.set(false);
          return;
        }
        this.activeUserId = userId;
        this.restoreForUser(userId);
      });
    });
  }

  hasUnresolvedPayment(paymentId: number): boolean {
    return this.blockedPaymentIds().has(paymentId);
  }

  getRecordForPayment(paymentId: number): UnresolvedRefundMutationRecord | null {
    return this._records().find((r) => r.paymentId === paymentId) ?? null;
  }

  beginRefundAttempt(params: {
    readonly paymentId: number;
    readonly orderId: number;
    readonly mode: AdminRefundMode;
    readonly amountCents: number;
    readonly idempotencyKey: string;
    readonly priorStatus: KnownPaymentRecordStatus;
    readonly priorRefundedCents: number;
    readonly baselineRefundCount: number;
  }): BeginRefundStorageResult {
    const userId = this.currentAdminUserId();
    if (userId === null) {
      return {
        ok: false,
        reason: 'unauthorized',
        message: 'Administrator sign-in is required before issuing a refund.',
      };
    }

    const cleanKey = params.idempotencyKey.trim();
    if (
      !isPositiveSafeInt(params.paymentId) ||
      !isPositiveSafeInt(params.orderId) ||
      !isPositiveSafeInt(params.amountCents) ||
      !cleanKey ||
      cleanKey.length > 128 ||
      !isKnownPaymentRecordStatus(params.priorStatus) ||
      !isNonNegativeSafeInt(params.priorRefundedCents) ||
      !isNonNegativeSafeInt(params.baselineRefundCount)
    ) {
      return {
        ok: false,
        reason: 'invalid-input',
        message: 'Refund recovery metadata parameters are invalid.',
      };
    }

    const parsed = this.readEnvelope();
    if (parsed.corrupted) {
      this._corrupted.set(true);
      this._records.set([]);
      return {
        ok: false,
        reason: 'corrupted',
        message:
          'Local refund recovery storage is corrupted. Refresh payments and confirm before issuing refunds.',
      };
    }

    const userEntries = parsed.entries.filter((e) => e.userId === userId);
    const others = parsed.entries.filter((e) => e.userId !== userId);
    const existing = userEntries.find((e) => e.paymentId === params.paymentId);
    if (existing) {
      return {
        ok: false,
        reason: 'already-unresolved',
        message:
          'This payment already has an unverified refund attempt. Verify refund status before starting another refund.',
      };
    }
    if (parsed.entries.length >= ADMIN_REFUND_UNRESOLVED_MAX_ENTRIES) {
      return {
        ok: false,
        reason: 'registry-full',
        message:
          'Too many unresolved refund verifications in this session. Verify or clear pending items first.',
      };
    }

    const entry: PersistedUnresolvedRefundMutation = {
      version: 1,
      userId,
      paymentId: params.paymentId,
      orderId: params.orderId,
      mode: params.mode,
      amountCents: params.amountCents,
      idempotencyKey: cleanKey,
      priorStatus: params.priorStatus,
      priorRefundedCents: params.priorRefundedCents,
      baselineRefundCount: params.baselineRefundCount,
      state: 'in-flight',
      updatedAtEpochMs: Date.now(),
    };

    const nextEntries = [...others, ...userEntries, entry];
    if (!this.writeEnvelope(nextEntries)) {
      return {
        ok: false,
        reason: 'storage-unavailable',
        message:
          'Session storage could not record refund recovery metadata. Refresh payments before retrying.',
      };
    }

    this._records.update((prev) => [
      ...prev.filter((r) => r.paymentId !== params.paymentId),
      this.toRecord(entry, 'pending', 'Submitting refund request to gateway...'),
    ]);
    return { ok: true };
  }

  markAmbiguous(paymentId: number, message: string): void {
    const userId = this.currentAdminUserId();
    if (userId === null || !isPositiveSafeInt(paymentId)) {
      return;
    }
    const parsed = this.readEnvelope();
    if (parsed.corrupted) {
      this._corrupted.set(true);
      return;
    }

    let updated: PersistedUnresolvedRefundMutation | null = null;
    const nextEntries = parsed.entries.map((entry) => {
      if (entry.userId === userId && entry.paymentId === paymentId) {
        updated = {
          ...entry,
          state: 'ambiguous',
          updatedAtEpochMs: Date.now(),
        };
        return updated;
      }
      return entry;
    });

    if (!updated) {
      return;
    }

    this.writeEnvelope(nextEntries);
    const resolvedUpdated: PersistedUnresolvedRefundMutation = updated;
    this._records.update((prev) => [
      ...prev.filter((r) => r.paymentId !== paymentId),
      this.toRecord(resolvedUpdated, 'pending', message),
    ]);
  }

  clearPayment(paymentId: number): void {
    const userId = this.currentAdminUserId();
    this._records.update((prev) => prev.filter((r) => r.paymentId !== paymentId));
    if (userId === null) {
      return;
    }
    const parsed = this.readEnvelope();
    if (parsed.corrupted) {
      return;
    }
    const filtered = parsed.entries.filter(
      (e) => !(e.userId === userId && e.paymentId === paymentId),
    );
    if (filtered.length !== parsed.entries.length) {
      this.writeEnvelope(filtered);
    }
  }

  markVerificationFailed(paymentId: number, message: string): void {
    this._records.update((prev) =>
      prev.map((rec) =>
        rec.paymentId === paymentId
          ? { ...rec, verificationStatus: 'verification-failed', message }
          : rec,
      ),
    );
  }

  reconcileWithServer(
    payment: PaymentDto,
    refunds: readonly PaymentRefundDto[],
    operationLookup: AdminRefundOperationLookupDto | null | undefined,
  ): ReconcileRefundAttemptOutcome | null {
    const record = this.getRecordForPayment(payment.id);
    if (!record) {
      return null;
    }

    if (!operationLookup) {
      const msg =
        'Exact refund operation lookup could not confirm server state. Keep unresolved protection active and retry verification.';
      this.markVerificationFailed(payment.id, msg);
      return { cleared: false, noticeKind: 'warning', message: msg };
    }

    if (
      operationLookup.paymentId !== payment.id ||
      operationLookup.idempotencyKey !== record.idempotencyKey
    ) {
      const msg =
        'Server operation lookup identity did not match the unresolved refund key. Refund remains locked fail-closed.';
      this.markVerificationFailed(payment.id, msg);
      return { cleared: false, noticeKind: 'error', message: msg };
    }

    if (!operationLookup.found) {
      const msg = operationLookup.usedOnDifferentPayment
        ? `Operation key ${record.idempotencyKey} is associated with another payment on the server. Do not reuse or bypass lock without ledger review.`
        : `Exact operation lookup found no persisted record yet for key ${record.idempotencyKey}. Because a delayed request could still commit, refund submission remains locked until confirmed.`;
      this._records.update((prev) =>
        prev.map((rec) =>
          rec.paymentId === payment.id
            ? {
                ...rec,
                verificationStatus: operationLookup.usedOnDifferentPayment
                  ? 'verification-failed'
                  : 'verified-absent',
                message: msg,
              }
            : rec,
        ),
      );
      return {
        cleared: false,
        noticeKind: operationLookup.usedOnDifferentPayment ? 'error' : 'warning',
        message: msg,
      };
    }

    const opRefund = operationLookup.refund;
    const opAmountCents = opRefund ? toCents(opRefund.amount) : null;
    if (
      !opRefund ||
      opRefund.paymentId !== payment.id ||
      opRefund.orderId !== record.orderId ||
      opAmountCents !== record.amountCents
    ) {
      const msg =
        'Persisted refund operation record contradicts the local payment or amount metadata. Refund remains locked.';
      this.markVerificationFailed(payment.id, msg);
      return { cleared: false, noticeKind: 'error', message: msg };
    }

    if (opRefund.status === 'PENDING' || payment.status === 'REFUND_PENDING') {
      const msg = `Verified exact operation ${opRefund.refundReference}: refund is currently PENDING confirmation on the server. Additional refunds remain blocked.`;
      this._records.update((prev) =>
        prev.map((rec) =>
          rec.paymentId === payment.id
            ? { ...rec, verificationStatus: 'verified-pending', message: msg }
            : rec,
        ),
      );
      return { cleared: false, noticeKind: 'warning', message: msg };
    }

    if (opRefund.status === 'COMPLETED') {
      const ledgerMatch = refunds.find(
        (r) =>
          r.id === opRefund.id &&
          r.refundReference === opRefund.refundReference &&
          r.status === 'COMPLETED' &&
          toCents(r.amount) === record.amountCents,
      );
      if (
        !ledgerMatch ||
        (payment.status !== 'PARTIALLY_REFUNDED' && payment.status !== 'REFUNDED')
      ) {
        const msg = `Operation ${opRefund.refundReference} completed, but the independent refund ledger or payment status is not yet consistent. Refresh and verify before retrying.`;
        this.markVerificationFailed(payment.id, msg);
        return { cleared: false, noticeKind: 'warning', message: msg };
      }
      const msg = `Verified exact refund ${opRefund.refundReference} ($${(record.amountCents / 100).toFixed(2)}, key ${record.idempotencyKey}) completed on ${payment.paymentReference} (new status: ${payment.status}).`;
      this.clearPayment(payment.id);
      return { cleared: true, noticeKind: 'success', message: msg };
    }

    if (opRefund.status === 'FAILED') {
      const reason = opRefund.failureReason ?? 'Gateway rejected refund';
      const msg = `Verified exact refund attempt ${opRefund.refundReference} failed (${reason}). Original settled balance was preserved and no automatic retry occurred.`;
      this._records.update((prev) =>
        prev.map((rec) =>
          rec.paymentId === payment.id
            ? { ...rec, verificationStatus: 'verified-failed', message: msg }
            : rec,
        ),
      );
      return { cleared: false, noticeKind: 'error', message: msg };
    }

    const unknownMsg = `Unrecognized server status for exact refund operation ${opRefund.refundReference}. Refund remains locked.`;
    this.markVerificationFailed(payment.id, unknownMsg);
    return { cleared: false, noticeKind: 'error', message: unknownMsg };
  }

  acknowledgeAndResetCorruptedStorage(): void {
    this._corrupted.set(false);
    this._records.set([]);
    this.storage.removeItem(ADMIN_REFUND_UNRESOLVED_STORAGE_KEY);
  }

  private restoreForUser(userId: number): void {
    const parsed = this.readEnvelope();
    if (parsed.corrupted) {
      this._corrupted.set(true);
      this._records.set([]);
      return;
    }
    this._corrupted.set(false);
    const mine = parsed.entries.filter((e) => e.userId === userId);
    this._records.set(
      mine.map((entry) =>
        this.toRecord(
          entry,
          'pending',
          entry.state === 'ambiguous'
            ? `Unresolved refund attempt ($${(entry.amountCents / 100).toFixed(2)}, key ${entry.idempotencyKey}) was interrupted earlier. Verify server state before issuing another refund.`
            : `Refund request ($${(entry.amountCents / 100).toFixed(2)}) did not complete cleanly before page reload. Click Verify Refund Status before acting.`,
        ),
      ),
    );
  }

  private readEnvelope():
    | { readonly corrupted: true }
    | { readonly corrupted: false; readonly entries: readonly PersistedUnresolvedRefundMutation[] } {
    const raw = this.storage.getItem(ADMIN_REFUND_UNRESOLVED_STORAGE_KEY);
    if (raw === null) {
      return { corrupted: false, entries: [] };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { corrupted: true };
      }
      const env = parsed as Record<string, unknown>;
      if (!hasExactKeys(env, ALLOWED_ENVELOPE_KEYS)) {
        return { corrupted: true };
      }
      const typed = parsed as Partial<PersistedRefundRegistryEnvelope>;
      if (typed.version !== 1 || !Array.isArray(typed.entries)) {
        return { corrupted: true };
      }
      if (typed.entries.length > ADMIN_REFUND_UNRESOLVED_MAX_ENTRIES) {
        return { corrupted: true };
      }
      if (!typed.entries.every((e) => isValidEntry(e))) {
        return { corrupted: true };
      }
      return { corrupted: false, entries: typed.entries };
    } catch {
      return { corrupted: true };
    }
  }

  private writeEnvelope(entries: readonly PersistedUnresolvedRefundMutation[]): boolean {
    if (entries.length === 0) {
      return this.storage.removeItem(ADMIN_REFUND_UNRESOLVED_STORAGE_KEY);
    }
    const payload: PersistedRefundRegistryEnvelope = { version: 1, entries };
    return this.storage.setItem(
      ADMIN_REFUND_UNRESOLVED_STORAGE_KEY,
      JSON.stringify(payload),
    );
  }

  private currentAdminUserId(): number | null {
    const userId = this.authStore.user()?.userId ?? null;
    if (
      !this.authStore.isAuthenticated() ||
      !this.authStore.isAdmin() ||
      !isPositiveSafeInt(userId)
    ) {
      return null;
    }
    this.activeUserId = userId;
    return userId;
  }

  private toRecord(
    entry: PersistedUnresolvedRefundMutation,
    verificationStatus: RefundMutationVerificationStatus,
    message: string,
  ): UnresolvedRefundMutationRecord {
    return {
      paymentId: entry.paymentId,
      orderId: entry.orderId,
      mode: entry.mode,
      amountCents: entry.amountCents,
      idempotencyKey: entry.idempotencyKey,
      priorStatus: entry.priorStatus,
      priorRefundedCents: entry.priorRefundedCents,
      baselineRefundCount: entry.baselineRefundCount,
      state: entry.state,
      updatedAtEpochMs: entry.updatedAtEpochMs,
      timestampIso: new Date(entry.updatedAtEpochMs).toISOString(),
      verificationStatus,
      message,
    };
  }
}
