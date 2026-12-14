import { SafeStorage } from '../../../core/utils/safe-storage';
import {
  hasExactAllowedKeys,
  isNonNegativeSafeInt,
  isPositiveSafeInt,
  readVersionedRegistryEnvelope,
  writeVersionedRegistryEnvelope,
} from './admin-mutation-storage.utils';

interface SampleEntry {
  readonly id: number;
  readonly tag: string;
}

class MemorySafeStorage extends SafeStorage {
  private readonly store = new Map<string, string>();
  failSet = false;
  failRemove = false;

  override getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  override setItem(key: string, value: string): boolean {
    if (this.failSet) {
      return false;
    }
    this.store.set(key, value);
    return true;
  }

  override removeItem(key: string): boolean {
    if (this.failRemove) {
      return false;
    }
    this.store.delete(key);
    return true;
  }

  raw(key: string): string | null {
    return this.store.get(key) ?? null;
  }
}

const isSampleEntry = (item: unknown): item is SampleEntry => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return false;
  }
  const obj = item as Record<string, unknown>;
  return (
    hasExactAllowedKeys(obj, new Set(['id', 'tag'])) &&
    isPositiveSafeInt(obj['id']) &&
    typeof obj['tag'] === 'string' &&
    obj['tag'].length > 0
  );
};

describe('admin-mutation-storage.utils', () => {
  const KEY = 'brevik.test.registry.v1';

  it('validates primitive safe integers and exact allowed keys', () => {
    expect(isPositiveSafeInt(1)).toBe(true);
    expect(isPositiveSafeInt(0)).toBe(false);
    expect(isPositiveSafeInt(1.5)).toBe(false);
    expect(isNonNegativeSafeInt(0)).toBe(true);
    expect(isNonNegativeSafeInt(-1)).toBe(false);
    expect(hasExactAllowedKeys({ a: 1, b: 2 }, new Set(['a', 'b']))).toBe(true);
    expect(hasExactAllowedKeys({ a: 1, b: 2, extra: 3 }, new Set(['a', 'b']))).toBe(false);
  });

  it('reads empty storage cleanly and round-trips valid versioned envelopes', () => {
    const storage = new MemorySafeStorage();
    expect(readVersionedRegistryEnvelope(storage, KEY, 10, isSampleEntry)).toEqual({
      corrupted: false,
      entries: [],
    });

    const entries: SampleEntry[] = [{ id: 10, tag: 'first' }];
    expect(writeVersionedRegistryEnvelope(storage, KEY, entries, 10)).toBe(true);
    expect(
      readVersionedRegistryEnvelope(storage, KEY, 10, isSampleEntry, (e) => `${e.id}:${e.tag}`),
    ).toEqual({
      corrupted: false,
      entries,
    });
  });

  it('fails closed on unsupported versions, unknown keys, excess entries, invalid entries, and dedup collisions', () => {
    const storage = new MemorySafeStorage();

    storage.setItem(KEY, JSON.stringify({ version: 2, entries: [] }));
    expect(readVersionedRegistryEnvelope(storage, KEY, 10, isSampleEntry).corrupted).toBe(true);

    storage.setItem(KEY, JSON.stringify({ version: 1, entries: [], unexpected: true }));
    expect(readVersionedRegistryEnvelope(storage, KEY, 10, isSampleEntry).corrupted).toBe(true);

    storage.setItem(
      KEY,
      JSON.stringify({
        version: 1,
        entries: [
          { id: 1, tag: 'a' },
          { id: 2, tag: 'b' },
          { id: 3, tag: 'c' },
        ],
      }),
    );
    expect(readVersionedRegistryEnvelope(storage, KEY, 2, isSampleEntry).corrupted).toBe(true);

    storage.setItem(
      KEY,
      JSON.stringify({
        version: 1,
        entries: [
          { id: 1, tag: 'dup' },
          { id: 1, tag: 'dup' },
        ],
      }),
    );
    expect(
      readVersionedRegistryEnvelope(storage, KEY, 10, isSampleEntry, (e) => String(e.id)).corrupted,
    ).toBe(true);
  });

  it('honors removeWhenEmpty semantics on write and rejects oversized writes', () => {
    const storage = new MemorySafeStorage();
    writeVersionedRegistryEnvelope(storage, KEY, [{ id: 1, tag: 'a' }], 5);
    expect(storage.raw(KEY)).not.toBeNull();

    // removeWhenEmpty = true (inventory/refund style)
    expect(writeVersionedRegistryEnvelope(storage, KEY, [], 5, true)).toBe(true);
    expect(storage.raw(KEY)).toBeNull();

    // removeWhenEmpty = false (order style preserves explicit empty envelope)
    expect(writeVersionedRegistryEnvelope(storage, KEY, [], 5, false)).toBe(true);
    expect(storage.raw(KEY)).toBe('{"version":1,"entries":[]}');

    // Exceeds maxEntries
    expect(
      writeVersionedRegistryEnvelope(
        storage,
        KEY,
        [
          { id: 1, tag: 'a' },
          { id: 2, tag: 'b' },
        ],
        1,
      ),
    ).toBe(false);
  });
});
