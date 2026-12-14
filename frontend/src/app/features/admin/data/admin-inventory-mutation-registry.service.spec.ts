import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { SafeStorage } from '../../../core/utils/safe-storage';
import {
  ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES,
  ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY,
  AdminInventoryMutationRegistry,
} from './admin-inventory-mutation-registry.service';

describe('AdminInventoryMutationRegistry', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  function setup(initialUser: AuthUser | null = {
    userId: 101,
    email: 'admin1@brevik.test',
    firstName: 'Ops',
    lastName: 'One',
    role: 'ADMIN',
  }, storageOverride?: Partial<SafeStorage>) {
    const isAuthSig = signal(initialUser !== null);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>(initialUser);

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminInventoryMutationRegistry,
        ...(storageOverride
          ? [
              {
                provide: SafeStorage,
                useValue: {
                  getItem: (k: string) => sessionStorage.getItem(k),
                  setItem: (k: string, v: string) => {
                    sessionStorage.setItem(k, v);
                    return true;
                  },
                  removeItem: (k: string) => {
                    sessionStorage.removeItem(k);
                    return true;
                  },
                  ...storageOverride,
                },
              },
            ]
          : []),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => isAuthSig() && userSig()?.role === 'ADMIN'),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
      ],
    });

    return {
      registry: TestBed.inject(AdminInventoryMutationRegistry),
      isAuthSig,
      epochSig,
      userSig,
    };
  }

  it('persists minimal write-ahead entries with zero PII/credentials and isolates admins and products', () => {
    const { registry, userSig, epochSig, isAuthSig } = setup();

    const started = registry.beginInFlightAddStock(101, 12, 5, 'SKU-012');
    expect(started.ok).toBe(true);

    const raw = sessionStorage.getItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(raw).not.toContain('admin1@brevik.test');
    expect(raw).not.toContain('SKU-012');
    expect(raw).not.toContain('Warehouse');

    const parsed = JSON.parse(raw!);
    expect(parsed.version).toBe(1);
    expect(parsed.entries).toHaveLength(1);
    expect(Object.keys(parsed.entries[0]).sort()).toEqual([
      'productId',
      'requestedQuantity',
      'state',
      'updatedAtEpochMs',
      'userId',
      'version',
    ]);
    expect(parsed.entries[0].state).toBe('in-flight');

    // Cross-product isolation
    expect(registry.getUnresolvedAddStock(12)).not.toBeNull();
    expect(registry.getUnresolvedAddStock(99)).toBeNull();

    // Mark ambiguous and switch to another ADMIN -> Admin 2 sees nothing while Admin 1 data remains intact
    registry.markAmbiguousAddStock(101, 12, 5, 'Timeout', 'SKU-012');
    userSig.set({
      userId: 202,
      email: 'admin2@brevik.test',
      firstName: 'Ops',
      lastName: 'Two',
      role: 'ADMIN',
    });
    epochSig.set(2);
    TestBed.flushEffects();
    expect(registry.unresolvedAddStockList()).toHaveLength(0);
    expect(registry.getUnresolvedAddStock(12)).toBeNull();

    // Logout hides everything from memory
    isAuthSig.set(false);
    userSig.set(null);
    TestBed.flushEffects();
    expect(registry.unresolvedAddStockList()).toHaveLength(0);

    // Same-account reauthentication restores Admin 1's warning despite new sessionEpoch!
    userSig.set({
      userId: 101,
      email: 'admin1@brevik.test',
      firstName: 'Ops',
      lastName: 'One',
      role: 'ADMIN',
    });
    isAuthSig.set(true);
    epochSig.set(3);
    TestBed.flushEffects();
    expect(registry.unresolvedAddStockList()).toHaveLength(1);
    expect(registry.getUnresolvedAddStock(12)?.requestedQuantity).toBe(5);
  });

  it('normalizes lingering in-flight entries conservatively to ambiguous after simulated browser reload', () => {
    sessionStorage.setItem(
      ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        entries: [
          {
            version: 1,
            userId: 101,
            productId: 7,
            requestedQuantity: 15,
            state: 'in-flight',
            updatedAtEpochMs: Date.now() - 1000,
          },
        ],
      }),
    );

    const { registry } = setup();
    const restored = registry.getUnresolvedAddStock(7);
    expect(restored).not.toBeNull();
    expect(restored?.state).toBe('ambiguous');
    expect(restored?.requestedQuantity).toBe(15);

    const reloadedRaw = JSON.parse(sessionStorage.getItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY)!);
    expect(reloadedRaw.entries[0].state).toBe('ambiguous');
  });

  it('fails closed on storage write failures, corrupted JSON/schema, and full registry capacity', () => {
    // 1. Storage write failure
    const setItemSpy = vi.fn().mockReturnValue(false);
    const unavailableEnv = setup(undefined, { setItem: setItemSpy });
    const failWrite = unavailableEnv.registry.beginInFlightAddStock(101, 1, 5);
    expect(failWrite.ok).toBe(false);
    if (!failWrite.ok) {
      expect(failWrite.reason).toBe('storage-unavailable');
    }
    expect(unavailableEnv.registry.getUnresolvedAddStock(1)).toBeNull();
    TestBed.resetTestingModule();
    sessionStorage.clear();

    // 2. Corrupted JSON fails closed without silent deletion and requires explicit confirmation reset
    sessionStorage.setItem(ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY, '{corrupted-json');
    const corruptEnv = setup();
    expect(corruptEnv.registry.storageCorrupted()).toBe(true);
    const blockedOnCorrupt = corruptEnv.registry.beginInFlightAddStock(101, 1, 5);
    expect(blockedOnCorrupt.ok).toBe(false);
    if (!blockedOnCorrupt.ok) {
      expect(blockedOnCorrupt.reason).toBe('corrupted');
    }
    expect(corruptEnv.registry.acknowledgeAndResetCorruptedStorage(false)).toBe(false);
    expect(corruptEnv.registry.storageCorrupted()).toBe(true);
    expect(corruptEnv.registry.acknowledgeAndResetCorruptedStorage(true)).toBe(true);
    expect(corruptEnv.registry.storageCorrupted()).toBe(false);
    TestBed.resetTestingModule();
    sessionStorage.clear();

    // 3. Unsupported schema version / extra unexpected keys fail closed too
    sessionStorage.setItem(
      ADMIN_INVENTORY_UNRESOLVED_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        entries: [
          {
            version: 2,
            userId: 101,
            productId: 1,
            requestedQuantity: 5,
            state: 'ambiguous',
            updatedAtEpochMs: Date.now(),
          },
        ],
      }),
    );
    const wrongVerEnv = setup();
    expect(wrongVerEnv.registry.storageCorrupted()).toBe(true);
    TestBed.resetTestingModule();
    sessionStorage.clear();

    // 4. Bounded entry limit rejects entry #26 without evicting existing entries
    const capEnv = setup();
    for (let i = 1; i <= ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES; i += 1) {
      expect(capEnv.registry.beginInFlightAddStock(101, i, 2).ok).toBe(true);
    }
    const overflowRes = capEnv.registry.beginInFlightAddStock(
      101,
      ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES + 1,
      2,
    );
    expect(overflowRes.ok).toBe(false);
    if (!overflowRes.ok) {
      expect(overflowRes.reason).toBe('registry-full');
    }
    expect(capEnv.registry.unresolvedAddStockList()).toHaveLength(
      ADMIN_INVENTORY_UNRESOLVED_MAX_ENTRIES,
    );
  });

  it('requires explicit confirmation before clearing unresolved warnings and protects pre-existing markers on 401/403', () => {
    const { registry } = setup();
    expect(registry.beginInFlightAddStock(101, 5, 10, 'SKU-5').ok).toBe(true);
    registry.markAmbiguousAddStock(101, 5, 10, 'Lost response', 'SKU-5');

    // auth-rejected does NOT wipe already-ambiguous marker
    registry.completeInFlightAddStock(101, 5, 'auth-rejected');
    expect(registry.getUnresolvedAddStock(5)).not.toBeNull();

    // Cannot clear without explicit confirmation
    expect(registry.acknowledgeAndClearAddStock(5, false)).toBe(false);
    expect(registry.getUnresolvedAddStock(5)).not.toBeNull();

    // Confirmed acknowledgment clears cleanly
    expect(registry.acknowledgeAndClearAddStock(5, true)).toBe(true);
    expect(registry.getUnresolvedAddStock(5)).toBeNull();
  });
});

