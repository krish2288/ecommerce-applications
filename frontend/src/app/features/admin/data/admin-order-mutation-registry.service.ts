import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { AuthStore } from '../../../core/auth/auth.store';
import { SafeStorage } from '../../../core/utils/safe-storage';
import {
  isKnownOrderStatus,
  KnownOrderStatus,
  OrderDto,
} from '../../orders/data/order.model';

export const ADMIN_ORDER_UNRESOLVED_STORAGE_KEY = 'brevik.admin.orders.status-unresolved.v1';
export const ADMIN_ORDER_UNRESOLVED_MAX_ENTRIES = 25;

export type PersistedOrderMutationState = 'in-flight' | 'ambiguous' | 'uncertain-refreshed';

export type OrderMutationVerificationStatus =
  | 'pending'
  | 'verified-refreshed'
  | 'verification-failed';

export interface PersistedUnresolvedOrderMutation {
  readonly version: 1;
  readonly userId: number;
  readonly orderId: number;
  readonly action: 'advance' | 'cancel';
  readonly previousStatus: KnownOrderStatus;
  readonly targetStatus: KnownOrderStatus;
  readonly state: PersistedOrderMutationState;
  readonly updatedAtEpochMs: number;
}

interface PersistedRegistryEnvelope {
  readonly version: 1;
  readonly entries: readonly PersistedUnresolvedOrderMutation[];
}

export interface UnresolvedOrderMutationRecord {
  readonly orderId: number;
  readonly action: 'advance' | 'cancel';
  readonly previousStatus: KnownOrderStatus;
  readonly targetStatus: KnownOrderStatus;
  readonly state: PersistedOrderMutationState;
  readonly updatedAtEpochMs: number;
  readonly timestampIso: string;
  readonly observedStatus: string | null;
  readonly verificationStatus: OrderMutationVerificationStatus;
  readonly message: string;
  readonly resolutionNote: string | null;
}

export type BeginOrderMutationStorageResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | 'unauthorized'
        | 'invalid-input'
        | 'corrupted'
        | 'registry-full'
        | 'storage-unavailable';
      readonly message: string;
    };

const VALID_PERSISTED_STATES = new Set<PersistedOrderMutationState>([
  'in-flight',
  'ambiguous',
  'uncertain-refreshed',
]);

const ALLOWED_ENVELOPE_KEYS = new Set(['version', 'entries']);
const ALLOWED_ENTRY_KEYS = new Set([
  'version',
  'userId',
  'orderId',
  'action',
  'previousStatus',
  'targetStatus',
  'state',
  'updatedAtEpochMs',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function hasExactKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  return keys.length === allowed.size && keys.every((k) => allowed.has(k));
}

function isValidEntry(value: unknown): value is PersistedUnresolvedOrderMutation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (!hasExactKeys(obj, ALLOWED_ENTRY_KEYS)) {
    return false;
  }
  const c = value as Partial<PersistedUnresolvedOrderMutation>;
  return (
    c.version === 1 &&
    isPositiveSafeInt(c.userId) &&
    isPositiveSafeInt(c.orderId) &&
    (c.action === 'advance' || c.action === 'cancel') &&
    typeof c.previousStatus === 'string' &&
    isKnownOrderStatus(c.previousStatus) &&
    typeof c.targetStatus === 'string' &&
    isKnownOrderStatus(c.targetStatus) &&
    typeof c.state === 'string' &&
    VALID_PERSISTED_STATES.has(c.state) &&
    typeof c.updatedAtEpochMs === 'number' &&
    Number.isSafeInteger(c.updatedAtEpochMs) &&
    c.updatedAtEpochMs > 0
  );
}

/**
 * Minimal session-scoped write-ahead registry for admin order status mutations.
 * Persists strictly `{ version, userId, orderId, action, previousStatus, targetStatus, state, updatedAtEpochMs }`
 * with zero addresses, customer PII, or JWT tokens.
 */
@Injectable({ providedIn: 'root' })
export class AdminOrderMutationRegistry {
  private readonly authStore = inject(AuthStore);
  private readonly storage = inject(SafeStorage);

  private readonly _corrupted = signal(false);
  private readonly _records = signal<readonly UnresolvedOrderMutationRecord[]>([]);
  private activeUserId: number | null = null;

  readonly corrupted = this._corrupted.asReadonly();
  readonly records = this._records.asReadonly();
  readonly hasUnresolved = computed(() => this._records().length > 0);
  readonly blockedOrderIds = computed(() => {
    const ids = new Set<number>();
    for (const r of this._records()) {
      ids.add(r.orderId);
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

  hasUnresolvedOrder(orderId: number): boolean {
    return this.blockedOrderIds().has(orderId);
  }

  getRecordForOrder(orderId: number): UnresolvedOrderMutationRecord | null {
    return this._records().find((r) => r.orderId === orderId) ?? null;
  }

  beginTransition(
    orderId: number,
    action: 'advance' | 'cancel',
    previousStatus: KnownOrderStatus,
    targetStatus: KnownOrderStatus,
  ): BeginOrderMutationStorageResult {
    const userId = this.currentAdminUserId();
    if (userId === null) {
      return {
        ok: false,
        reason: 'unauthorized',
        message: 'Administrator sign-in is required before changing order status.',
      };
    }
    if (
      !isPositiveSafeInt(orderId) ||
      !isKnownOrderStatus(previousStatus) ||
      !isKnownOrderStatus(targetStatus)
    ) {
      return {
        ok: false,
        reason: 'invalid-input',
        message: 'Order status request parameters are invalid.',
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
          'Local order recovery data is unreadable. Refresh orders and confirm before retrying.',
      };
    }

    const userEntries = parsed.entries.filter((e) => e.userId === userId);
    const others = parsed.entries.filter((e) => e.userId !== userId);
    const existing = userEntries.find((e) => e.orderId === orderId);
    if (!existing && parsed.entries.length >= ADMIN_ORDER_UNRESOLVED_MAX_ENTRIES) {
      return {
        ok: false,
        reason: 'registry-full',
        message:
          'Too many unverified order status updates in this session. Verify pending items first.',
      };
    }

    const nowMs = Date.now();
    const nextEntry: PersistedUnresolvedOrderMutation = {
      version: 1,
      userId,
      orderId,
      action,
      previousStatus,
      targetStatus,
      state: 'in-flight',
      updatedAtEpochMs: nowMs,
    };

    const nextEntries = [
      ...others,
      ...userEntries.filter((e) => e.orderId !== orderId),
      nextEntry,
    ];
    if (!this.writeEnvelope(nextEntries)) {
      return {
        ok: false,
        reason: 'storage-unavailable',
        message:
          'Session storage could not record recovery metadata. Refresh before retrying status changes.',
      };
    }

    this._records.update((prev) => [
      ...prev.filter((r) => r.orderId !== orderId),
      this.toRecord(nextEntry, 'Submitting order status update...', null, 'pending', null),
    ]);
    return { ok: true };
  }

  markAmbiguous(orderId: number, message: string): void {
    const userId = this.currentAdminUserId();
    if (userId === null) {
      return;
    }
    const parsed = this.readEnvelope();
    if (parsed.corrupted) {
      this._corrupted.set(true);
      this._records.set([]);
      return;
    }
    const entry = parsed.entries.find((e) => e.userId === userId && e.orderId === orderId);
    if (!entry) {
      return;
    }
    const nowMs = Date.now();
    const updated: PersistedUnresolvedOrderMutation = {
      ...entry,
      state: 'ambiguous',
      updatedAtEpochMs: nowMs,
    };
    const nextEntries = parsed.entries.map((e) =>
      e.userId === userId && e.orderId === orderId ? updated : e,
    );
    if (this.writeEnvelope(nextEntries)) {
      this._records.update((prev) => [
        ...prev.filter((r) => r.orderId !== orderId),
        this.toRecord(updated, message, null, 'pending', null),
      ]);
    }
  }

  reconcileWithServerOrder(
    order: OrderDto,
  ): 'none' | 'confirmed' | 'diverged' | 'still-uncertain' {
    const record = this.getRecordForOrder(order.id);
    if (!record || this._corrupted()) {
      return 'none';
    }

    if (order.orderStatus === record.targetStatus) {
      this.clearOrder(order.id);
      return 'confirmed';
    }

    if (order.orderStatus !== record.previousStatus) {
      this.clearOrder(order.id);
      return 'diverged';
    }

    const userId = this.currentAdminUserId();
    if (userId !== null) {
      const parsed = this.readEnvelope();
      if (!parsed.corrupted) {
        const nowMs = Date.now();
        const nextEntries = parsed.entries.map((e) =>
          e.userId === userId && e.orderId === order.id
            ? { ...e, state: 'uncertain-refreshed' as const, updatedAtEpochMs: nowMs }
            : e,
        );
        this.writeEnvelope(nextEntries);
      }
    }

    const note = `Authoritative server check shows status remains ${order.orderStatus} (expected ${record.targetStatus}). Previous status request may not have committed.`;
    this._records.update((prev) =>
      prev.map((r) =>
        r.orderId === order.id
          ? {
              ...r,
              state: 'uncertain-refreshed',
              observedStatus: order.orderStatus,
              verificationStatus: 'verified-refreshed',
              message: note,
              resolutionNote: note,
            }
          : r,
      ),
    );
    return 'still-uncertain';
  }

  markVerificationFailed(orderId: number, errorMessage: string): void {
    this._records.update((prev) =>
      prev.map((r) =>
        r.orderId === orderId
          ? {
              ...r,
              verificationStatus: 'verification-failed',
              message: errorMessage,
            }
          : r,
      ),
    );
  }

  clearOrder(orderId: number): void {
    const userId = this.currentAdminUserId();
    this._records.update((prev) => prev.filter((r) => r.orderId !== orderId));
    if (userId === null) {
      return;
    }
    const parsed = this.readEnvelope();
    if (parsed.corrupted) {
      return;
    }
    const nextEntries = parsed.entries.filter(
      (e) => !(e.userId === userId && e.orderId === orderId),
    );
    if (nextEntries.length === 0) {
      this.storage.removeItem(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY);
    } else {
      this.writeEnvelope(nextEntries);
    }
  }

  acknowledgeAndResetCorruptedStorage(): boolean {
    if (this.currentAdminUserId() === null || !this._corrupted()) {
      return false;
    }
    this.storage.removeItem(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY);
    this._corrupted.set(false);
    this._records.set([]);
    return true;
  }

  private currentAdminUserId(): number | null {
    if (!this.authStore.isAuthenticated() || !this.authStore.isAdmin()) {
      return null;
    }
    const id = this.authStore.user()?.userId;
    return isPositiveSafeInt(id) ? id : null;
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
    if (mine.length === 0) {
      this._records.set([]);
      return;
    }

    const nowMs = Date.now();
    let changed = false;
    const promoted = parsed.entries.map((e) => {
      if (e.userId === userId && e.state === 'in-flight') {
        changed = true;
        return { ...e, state: 'ambiguous' as const, updatedAtEpochMs: nowMs };
      }
      return e;
    });
    if (changed) {
      this.writeEnvelope(promoted);
    }

    this._records.set(
      promoted
        .filter((e) => e.userId === userId)
        .map((e) =>
          this.toRecord(
            e,
            `Previous request to change Order #${e.orderId} (${e.previousStatus} -> ${e.targetStatus}) was interrupted. Verify current order status before repeating.`,
            null,
            'pending',
            null,
          ),
        ),
    );
  }

  private toRecord(
    entry: PersistedUnresolvedOrderMutation,
    message: string,
    observedStatus: string | null,
    verificationStatus: OrderMutationVerificationStatus,
    resolutionNote: string | null,
  ): UnresolvedOrderMutationRecord {
    return {
      orderId: entry.orderId,
      action: entry.action,
      previousStatus: entry.previousStatus,
      targetStatus: entry.targetStatus,
      state: entry.state,
      updatedAtEpochMs: entry.updatedAtEpochMs,
      timestampIso: new Date(entry.updatedAtEpochMs).toISOString(),
      observedStatus,
      verificationStatus,
      message,
      resolutionNote,
    };
  }

  private readEnvelope(): {
    readonly entries: readonly PersistedUnresolvedOrderMutation[];
    readonly corrupted: boolean;
  } {
    const raw = this.storage.getItem(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY);
    if (raw === null) {
      return { entries: [], corrupted: false };
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { entries: [], corrupted: true };
      }
      const obj = parsed as Record<string, unknown>;
      if (!hasExactKeys(obj, ALLOWED_ENVELOPE_KEYS) || obj['version'] !== 1 || !Array.isArray(obj['entries'])) {
        return { entries: [], corrupted: true };
      }
      const entries = obj['entries'] as unknown[];
      if (entries.length > ADMIN_ORDER_UNRESOLVED_MAX_ENTRIES) {
        return { entries: [], corrupted: true };
      }
      for (const entry of entries) {
        if (!isValidEntry(entry)) {
          return { entries: [], corrupted: true };
        }
      }
      return {
        entries: entries as readonly PersistedUnresolvedOrderMutation[],
        corrupted: false,
      };
    } catch {
      return { entries: [], corrupted: true };
    }
  }

  private writeEnvelope(entries: readonly PersistedUnresolvedOrderMutation[]): boolean {
    const envelope: PersistedRegistryEnvelope = { version: 1, entries };
    try {
      return this.storage.setItem(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY, JSON.stringify(envelope));
    } catch {
      return false;
    }
  }
}
