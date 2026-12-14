import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { AuthStore } from '../../../core/auth/auth.store';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { MAX_JAVA_INVENTORY_INT } from '../../inventory/data/inventory-api.service';
import { InventoryDto, InventoryStockStatus } from '../../inventory/data/inventory.model';

export const ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY =
  'brevik.admin.inventory.replenishment-unresolved.v1';
export const ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES = 25;

export type PersistedReplenishmentState = 'in-flight' | 'ambiguous' | 'uncertain-refreshed';

export type UnresolvedVerificationStatus =
  | 'pending'
  | 'verified-refreshed'
  | 'verification-failed';

export interface PersistedUnresolvedReplenishmentEntry {
  readonly version: 1;
  readonly userId: number;
  readonly productId: number;
  readonly requestedQuantity: number;
  readonly state: PersistedReplenishmentState;
  readonly updatedAtEpochMs: number;
}

interface PersistedRegistryEnvelope {
  readonly version: 1;
  readonly entries: readonly PersistedUnresolvedReplenishmentEntry[];
}

export interface UnresolvedAddStockRecord {
  readonly productId: number;
  readonly requestedQuantity: number;
  readonly state: PersistedReplenishmentState;
  readonly updatedAtEpochMs: number;
  readonly timestampIso: string;
  readonly sku: string | null;
  readonly observedAvailable: number | null;
  readonly observedReserved: number | null;
  readonly observedStatus: InventoryStockStatus | null;
  readonly verificationStatus: UnresolvedVerificationStatus;
  readonly message: string;
  readonly resolutionNote: string | null;
}

export type BeginAddStockStorageResult =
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

const VALID_PERSISTED_STATES = new Set<PersistedReplenishmentState>([
  'in-flight',
  'ambiguous',
  'uncertain-refreshed',
]);

const ALLOWED_ENVELOPE_KEYS = new Set(['version', 'entries']);
const ALLOWED_ENTRY_KEYS = new Set([
  'version',
  'userId',
  'productId',
  'requestedQuantity',
  'state',
  'updatedAtEpochMs',
]);

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function hasExactAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== allowed.size) {
    return false;
  }
  return keys.every((key) => allowed.has(key));
}

function isValidPersistedEntry(value: unknown): value is PersistedUnresolvedReplenishmentEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (!hasExactAllowedKeys(obj, ALLOWED_ENTRY_KEYS)) {
    return false;
  }
  const candidate = value as Partial<PersistedUnresolvedReplenishmentEntry>;
  return (
    candidate.version === 1 &&
    isPositiveSafeInt(candidate.userId) &&
    isPositiveSafeInt(candidate.productId) &&
    isPositiveSafeInt(candidate.requestedQuantity) &&
    candidate.requestedQuantity <= MAX_JAVA_INVENTORY_INT &&
    typeof candidate.state === 'string' &&
    VALID_PERSISTED_STATES.has(candidate.state as PersistedReplenishmentState) &&
    typeof candidate.updatedAtEpochMs === 'number' &&
    Number.isFinite(candidate.updatedAtEpochMs) &&
    candidate.updatedAtEpochMs > 0
  );
}

interface ParsedRegistry {
  readonly entries: readonly PersistedUnresolvedReplenishmentEntry[];
  readonly corrupted: boolean;
}

function buildDefaultUnresolvedMessage(
  productLabel: string,
  requestedQuantity: number,
  state: PersistedReplenishmentState,
): string {
  if (state === 'uncertain-refreshed') {
    return `A previous stock addition of +${requestedQuantity} units for ${productLabel} had an unconfirmed response. Stock numbers were refreshed, but whether that addition completed still requires verification before submitting again.`;
  }
  return `A previous stock addition of +${requestedQuantity} units for ${productLabel} did not receive confirmation. Verify current stock balance before repeating stock addition.`;
}

/**
 * Identity-scoped, write-ahead `sessionStorage` recovery registry for additive `add-stock`
 * inventory operations (`brevik.admin.inventory.replenishment-unresolved.v1`).
 *
 * Security & correctness invariants:
 * - Persists ONLY `{ version, userId, productId, requestedQuantity, state, updatedAtEpochMs }`
 *   (no JWTs, passwords, emails, warehouses, or full payloads).
 * - Binds records to the stable authenticated `ADMIN` `userId` (surviving F5 reload &
 *   same-account reauthentication while strictly isolating different admins & anonymous views).
 * - Fails closed on unavailable storage, full capacity (25 entries), or corrupted storage JSON.
 * - Normalizes lingering `'in-flight'` records from an interrupted page lifecycle conservatively
 *   to `'ambiguous'` on boot/reload.
 * - Requires explicit admin acknowledgment before clearing or unlocking repeat replenishment.
 */
@Injectable({ providedIn: 'root' })
export class AdminInventoryMutationRegistry {
  private readonly authStore = inject(AuthStore);
  private readonly storage = inject(SafeStorage);
  private readonly destroyRef = inject(DestroyRef);

  private readonly _unresolvedAddStock = signal<ReadonlyMap<number, UnresolvedAddStockRecord>>(
    new Map(),
  );
  private readonly _storageCorrupted = signal<boolean>(false);

  private readonly runtimeMeta = new Map<
    string,
    {
      sku: string | null;
      observedAvailable: number | null;
      observedReserved: number | null;
      observedStatus: InventoryStockStatus | null;
      verificationStatus: UnresolvedVerificationStatus;
      message: string | null;
      resolutionNote: string | null;
    }
  >();

  private activeAdminUserId: number | null = null;

  readonly unresolvedAddStockMap = this._unresolvedAddStock.asReadonly();
  readonly unresolvedAddStockList = computed(() => Array.from(this._unresolvedAddStock().values()));
  readonly storageCorrupted = this._storageCorrupted.asReadonly();
  readonly hasUnresolvedOrCorrupted = computed(
    () => this._storageCorrupted() || this._unresolvedAddStock().size > 0,
  );

  constructor() {
    this.normalizeInFlightEntriesOnBoot();
    this.syncForCurrentSession();

    effect(() => {
      // Subscribe to auth state transitions (login, logout, account switch, session expiry)
      this.authStore.isAuthenticated();
      this.authStore.isAdmin();
      this.authStore.sessionEpoch();
      this.authStore.user();
      untracked(() => {
        this.syncForCurrentSession();
      });
    });

    this.destroyRef.onDestroy(() => {
      this._unresolvedAddStock.set(new Map());
      this._storageCorrupted.set(false);
      this.runtimeMeta.clear();
      this.activeAdminUserId = null;
    });
  }

  getUnresolvedAddStock(productId: number): UnresolvedAddStockRecord | null {
    return this._unresolvedAddStock().get(productId) ?? null;
  }

  hasUnresolvedOrCorruptedFor(productId: number): boolean {
    return this._storageCorrupted() || this._unresolvedAddStock().has(productId);
  }

  /**
   * Synchronizes in-memory reactive state against `sessionStorage` and current `AuthStore`.
   * Immediately hides all records when anonymous, non-ADMIN, or switched to another admin.
   */
  syncForCurrentSession(): void {
    const adminUserId = this.getAuthorizedAdminUserId();
    if (adminUserId === null) {
      this.activeAdminUserId = null;
      this._unresolvedAddStock.set(new Map());
      this._storageCorrupted.set(false);
      return;
    }

    if (this.activeAdminUserId !== adminUserId) {
      this.activeAdminUserId = adminUserId;
    }

    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      this._storageCorrupted.set(true);
      this._unresolvedAddStock.set(new Map());
      return;
    }

    this._storageCorrupted.set(false);
    this.rebuildActiveMap(adminUserId, parsed.entries);
  }

  /**
   * Write-ahead persistence called BEFORE dispatching `POST /api/inventory/{productId}/add-stock`.
   * Fails closed if storage is corrupted, unavailable, or full.
   */
  beginInFlightAddStock(
    expectedUserId: number,
    productId: number,
    requestedQuantity: number,
    sku?: string | null,
  ): BeginAddStockStorageResult {
    const activeUserId = this.getAuthorizedAdminUserId();
    if (activeUserId === null || activeUserId !== expectedUserId) {
      return {
        ok: false,
        reason: 'unauthorized',
        message: 'Administrator authorization is required before adding stock.',
      };
    }
    if (
      !isPositiveSafeInt(productId) ||
      !isPositiveSafeInt(requestedQuantity) ||
      requestedQuantity > MAX_JAVA_INVENTORY_INT
    ) {
      return {
        ok: false,
        reason: 'invalid-input',
        message: 'Invalid stock addition parameters.',
      };
    }

    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      this._storageCorrupted.set(true);
      this._unresolvedAddStock.set(new Map());
      return {
        ok: false,
        reason: 'corrupted',
        message:
          'Local stock replenishment recovery storage is unreadable or invalid. Stock addition is blocked until you review inventory and confirm resetting recovery state.',
      };
    }

    const existingIdx = parsed.entries.findIndex(
      (entry) => entry.userId === activeUserId && entry.productId === productId,
    );
    if (existingIdx < 0 && parsed.entries.length >= ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES) {
      return {
        ok: false,
        reason: 'registry-full',
        message:
          'Too many unverified stock replenishment warnings are pending in this browser session (limit 25). Review and acknowledge pending warnings before adding stock to another product.',
      };
    }

    const nextEntry: PersistedUnresolvedReplenishmentEntry = {
      version: 1,
      userId: activeUserId,
      productId,
      requestedQuantity,
      state: 'in-flight',
      updatedAtEpochMs: Date.now(),
    };

    const nextEntries = [...parsed.entries];
    if (existingIdx >= 0) {
      nextEntries[existingIdx] = nextEntry;
    } else {
      nextEntries.push(nextEntry);
    }

    if (!this.writeStorageRegistry(nextEntries)) {
      return {
        ok: false,
        reason: 'storage-unavailable',
        message:
          'Browser session recovery storage is unavailable or full. Stock addition was blocked before sending to prevent unrecoverable duplicate writes.',
      };
    }

    const metaKey = this.metaKey(activeUserId, productId);
    const trimmedSku = sku?.trim() || this.runtimeMeta.get(metaKey)?.sku || null;
    this.runtimeMeta.set(metaKey, {
      sku: trimmedSku,
      observedAvailable: this.runtimeMeta.get(metaKey)?.observedAvailable ?? null,
      observedReserved: this.runtimeMeta.get(metaKey)?.observedReserved ?? null,
      observedStatus: this.runtimeMeta.get(metaKey)?.observedStatus ?? null,
      verificationStatus: 'pending',
      message: null,
      resolutionNote: null,
    });
    this._storageCorrupted.set(false);
    this.rebuildActiveMap(activeUserId, nextEntries);
    return { ok: true };
  }

  /**
   * Resolves a completed or definitively rejected in-flight `add-stock` attempt.
   * For `auth-rejected` (401/403 Gateway pre-checks), clears ONLY if the entry is currently
   * `'in-flight'`; pre-existing `'ambiguous'`/`'uncertain-refreshed'` markers are preserved.
   */
  completeInFlightAddStock(
    expectedUserId: number,
    productId: number,
    outcome: 'confirmed' | 'rejected' | 'auth-rejected',
  ): void {
    if (!isPositiveSafeInt(expectedUserId) || !isPositiveSafeInt(productId)) {
      return;
    }
    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      return;
    }
    const match = parsed.entries.find(
      (entry) => entry.userId === expectedUserId && entry.productId === productId,
    );
    if (!match) {
      return;
    }
    if (outcome === 'auth-rejected' && match.state !== 'in-flight') {
      return;
    }
    const remaining = parsed.entries.filter(
      (entry) => !(entry.userId === expectedUserId && entry.productId === productId),
    );
    this.writeStorageRegistry(remaining);
    this.runtimeMeta.delete(this.metaKey(expectedUserId, productId));
    this.syncForCurrentSession();
  }

  markAmbiguousAddStock(
    expectedUserId: number,
    productId: number,
    requestedQuantity: number,
    message?: string | null,
    sku?: string | null,
  ): void {
    if (
      !isPositiveSafeInt(expectedUserId) ||
      !isPositiveSafeInt(productId) ||
      !isPositiveSafeInt(requestedQuantity)
    ) {
      return;
    }
    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      this._storageCorrupted.set(true);
      this._unresolvedAddStock.set(new Map());
      return;
    }

    const existingIdx = parsed.entries.findIndex(
      (entry) => entry.userId === expectedUserId && entry.productId === productId,
    );
    if (existingIdx < 0 && parsed.entries.length >= ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES) {
      return;
    }

    const updated: PersistedUnresolvedReplenishmentEntry = {
      version: 1,
      userId: expectedUserId,
      productId,
      requestedQuantity,
      state: 'ambiguous',
      updatedAtEpochMs: Date.now(),
    };

    const nextEntries = [...parsed.entries];
    if (existingIdx >= 0) {
      nextEntries[existingIdx] = updated;
    } else {
      nextEntries.push(updated);
    }

    if (!this.writeStorageRegistry(nextEntries)) {
      return;
    }

    const metaKey = this.metaKey(expectedUserId, productId);
    const prevMeta = this.runtimeMeta.get(metaKey);
    this.runtimeMeta.set(metaKey, {
      sku: sku?.trim() || prevMeta?.sku || null,
      observedAvailable: prevMeta?.observedAvailable ?? null,
      observedReserved: prevMeta?.observedReserved ?? null,
      observedStatus: prevMeta?.observedStatus ?? null,
      verificationStatus: 'pending',
      message: message?.trim() || prevMeta?.message || null,
      resolutionNote: prevMeta?.resolutionNote ?? null,
    });
    this.syncForCurrentSession();
  }

  markInFlightAborted(expectedUserId: number, productId: number): void {
    if (!isPositiveSafeInt(expectedUserId) || !isPositiveSafeInt(productId)) {
      return;
    }
    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      return;
    }
    const match = parsed.entries.find(
      (entry) =>
        entry.userId === expectedUserId &&
        entry.productId === productId &&
        entry.state === 'in-flight',
    );
    if (!match) {
      return;
    }
    this.markAmbiguousAddStock(
      expectedUserId,
      productId,
      match.requestedQuantity,
      'Navigation interrupted this stock addition before server confirmation arrived. Verify current inventory before repeating.',
    );
  }

  applyVerificationSnapshot(
    expectedUserId: number,
    productId: number,
    latestInventory: InventoryDto,
    resolutionNote?: string | null,
  ): void {
    if (!isPositiveSafeInt(expectedUserId) || !isPositiveSafeInt(productId)) {
      return;
    }
    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      return;
    }
    const idx = parsed.entries.findIndex(
      (entry) => entry.userId === expectedUserId && entry.productId === productId,
    );
    if (idx < 0) {
      return;
    }
    const current = parsed.entries[idx];
    const nextEntries = [...parsed.entries];
    nextEntries[idx] = {
      ...current,
      state: 'uncertain-refreshed',
      updatedAtEpochMs: Date.now(),
    };
    if (!this.writeStorageRegistry(nextEntries)) {
      return;
    }

    const metaKey = this.metaKey(expectedUserId, productId);
    const prevMeta = this.runtimeMeta.get(metaKey);
    this.runtimeMeta.set(metaKey, {
      sku: latestInventory.sku || prevMeta?.sku || null,
      observedAvailable: latestInventory.availableQuantity,
      observedReserved: latestInventory.reservedQuantity,
      observedStatus: latestInventory.stockStatus,
      verificationStatus: 'verified-refreshed',
      message: prevMeta?.message ?? null,
      resolutionNote:
        resolutionNote ??
        `Server currently shows ${latestInventory.availableQuantity} available (${latestInventory.reservedQuantity} reserved). Confirm with your warehouse receiving records before repeating stock addition.`,
    });
    this.syncForCurrentSession();
  }

  markVerificationFailed(
    expectedUserId: number,
    productId: number,
    reasonNote?: string | null,
  ): void {
    if (!isPositiveSafeInt(expectedUserId) || !isPositiveSafeInt(productId)) {
      return;
    }
    const metaKey = this.metaKey(expectedUserId, productId);
    const prevMeta = this.runtimeMeta.get(metaKey);
    this.runtimeMeta.set(metaKey, {
      sku: prevMeta?.sku ?? null,
      observedAvailable: prevMeta?.observedAvailable ?? null,
      observedReserved: prevMeta?.observedReserved ?? null,
      observedStatus: prevMeta?.observedStatus ?? null,
      verificationStatus: 'verification-failed',
      message: prevMeta?.message ?? null,
      resolutionNote:
        reasonNote ??
        'Verification could not complete because Inventory Service could not be reached. Do not repeat this stock addition until inventory can be refreshed and verified.',
    });
    this.syncForCurrentSession();
  }

  /**
   * Enriches runtime display metadata (SKU / observed quantities) from loaded inventory rows
   * without altering persisted state or clearing unresolved warnings.
   */
  enrichDisplayMetadata(records: readonly InventoryDto[]): void {
    const adminUserId = this.getAuthorizedAdminUserId();
    if (adminUserId === null || this._storageCorrupted()) {
      return;
    }
    const currentMap = this._unresolvedAddStock();
    if (currentMap.size === 0) {
      return;
    }
    const byId = new Map(records.map((item) => [item.productId, item]));
    let changed = false;
    for (const productId of currentMap.keys()) {
      const inv = byId.get(productId);
      if (!inv) {
        continue;
      }
      const metaKey = this.metaKey(adminUserId, productId);
      const prevMeta = this.runtimeMeta.get(metaKey);
      if (
        prevMeta?.sku !== inv.sku ||
        prevMeta?.observedAvailable !== inv.availableQuantity ||
        prevMeta?.observedReserved !== inv.reservedQuantity
      ) {
        this.runtimeMeta.set(metaKey, {
          sku: inv.sku,
          observedAvailable: inv.availableQuantity,
          observedReserved: inv.reservedQuantity,
          observedStatus: inv.stockStatus,
          verificationStatus: prevMeta?.verificationStatus ?? 'pending',
          message: prevMeta?.message ?? null,
          resolutionNote: prevMeta?.resolutionNote ?? null,
        });
        changed = true;
      }
    }
    if (changed) {
      this.syncForCurrentSession();
    }
  }

  /**
   * Explicit administrator acknowledgment required to clear an unresolved warning for one product.
   * Rejects clearing unless `confirmedByAdmin === true` and authenticated ADMIN owns the entry.
   */
  acknowledgeAndClearAddStock(productId: number, confirmedByAdmin: boolean): boolean {
    if (!confirmedByAdmin || !isPositiveSafeInt(productId)) {
      return false;
    }
    const adminUserId = this.getAuthorizedAdminUserId();
    if (adminUserId === null) {
      return false;
    }
    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      return false;
    }
    const remaining = parsed.entries.filter(
      (entry) => !(entry.userId === adminUserId && entry.productId === productId),
    );
    if (remaining.length === parsed.entries.length) {
      return false;
    }
    if (!this.writeStorageRegistry(remaining)) {
      return false;
    }
    this.runtimeMeta.delete(this.metaKey(adminUserId, productId));
    this.syncForCurrentSession();
    return true;
  }

  /**
   * Explicit administrator acknowledgment required to reset corrupted local recovery storage.
   */
  acknowledgeAndResetCorruptedStorage(confirmedByAdmin: boolean): boolean {
    if (!confirmedByAdmin) {
      return false;
    }
    const adminUserId = this.getAuthorizedAdminUserId();
    if (adminUserId === null) {
      return false;
    }
    if (!this.storage.removeItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY)) {
      return false;
    }
    this._storageCorrupted.set(false);
    this.runtimeMeta.clear();
    this.syncForCurrentSession();
    return true;
  }

  private normalizeInFlightEntriesOnBoot(): void {
    const parsed = this.readStorageRegistry();
    if (parsed.corrupted) {
      return;
    }
    let changed = false;
    const normalized = parsed.entries.map((entry) => {
      if (entry.state !== 'in-flight') {
        return entry;
      }
      changed = true;
      return {
        ...entry,
        state: 'ambiguous' as const,
      };
    });
    if (changed) {
      this.writeStorageRegistry(normalized);
    }
  }

  private rebuildActiveMap(
    adminUserId: number,
    entries: readonly PersistedUnresolvedReplenishmentEntry[],
  ): void {
    const next = new Map<number, UnresolvedAddStockRecord>();
    for (const entry of entries) {
      if (entry.userId !== adminUserId) {
        continue;
      }
      const meta = this.runtimeMeta.get(this.metaKey(adminUserId, entry.productId));
      const productLabel = meta?.sku ? `${meta.sku} (Product #${entry.productId})` : `Product #${entry.productId}`;
      const effectiveStatus: UnresolvedVerificationStatus =
        meta?.verificationStatus ??
        (entry.state === 'uncertain-refreshed' ? 'verified-refreshed' : 'pending');
      next.set(entry.productId, {
        productId: entry.productId,
        requestedQuantity: entry.requestedQuantity,
        state: entry.state,
        updatedAtEpochMs: entry.updatedAtEpochMs,
        timestampIso: new Date(entry.updatedAtEpochMs).toISOString(),
        sku: meta?.sku ?? null,
        observedAvailable: meta?.observedAvailable ?? null,
        observedReserved: meta?.observedReserved ?? null,
        observedStatus: meta?.observedStatus ?? null,
        verificationStatus: effectiveStatus,
        message:
          meta?.message ??
          buildDefaultUnresolvedMessage(productLabel, entry.requestedQuantity, entry.state),
        resolutionNote: meta?.resolutionNote ?? null,
      });
    }
    this._unresolvedAddStock.set(next);
  }

  private readStorageRegistry(): ParsedRegistry {
    const raw = this.storage.getItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY);
    if (!raw) {
      return { entries: [], corrupted: false };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { entries: [], corrupted: true };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { entries: [], corrupted: true };
    }
    const obj = parsed as Record<string, unknown>;
    if (!hasExactAllowedKeys(obj, ALLOWED_ENVELOPE_KEYS)) {
      return { entries: [], corrupted: true };
    }
    const envelope = parsed as Partial<PersistedRegistryEnvelope>;
    if (
      envelope.version !== 1 ||
      !Array.isArray(envelope.entries) ||
      envelope.entries.length > ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES
    ) {
      return { entries: [], corrupted: true };
    }

    const seenKeys = new Set<string>();
    const validEntries: PersistedUnresolvedReplenishmentEntry[] = [];
    for (const item of envelope.entries) {
      if (!isValidPersistedEntry(item)) {
        return { entries: [], corrupted: true };
      }
      const dedupKey = `${item.userId}:${item.productId}`;
      if (seenKeys.has(dedupKey)) {
        return { entries: [], corrupted: true };
      }
      seenKeys.add(dedupKey);
      validEntries.push(item);
    }
    return { entries: validEntries, corrupted: false };
  }

  private writeStorageRegistry(entries: readonly PersistedUnresolvedReplenishmentEntry[]): boolean {
    if (entries.length > ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES) {
      return false;
    }
    if (entries.length === 0) {
      return this.storage.removeItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY);
    }
    try {
      const envelope: PersistedRegistryEnvelope = {
        version: 1,
        entries,
      };
      return this.storage.setItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY, JSON.stringify(envelope));
    } catch {
      return false;
    }
  }

  private getAuthorizedAdminUserId(): number | null {
    if (!this.authStore.isAuthenticated() || !this.authStore.isAdmin()) {
      return null;
    }
    const userId = this.authStore.user()?.userId ?? null;
    return isPositiveSafeInt(userId) ? userId : null;
  }

  private metaKey(userId: number, productId: number): string {
    return `${userId}:${productId}`;
  }
}
