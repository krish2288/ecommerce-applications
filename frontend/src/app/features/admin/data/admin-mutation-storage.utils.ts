import { SafeStorage } from '../../../core/utils/safe-storage';

const ALLOWED_ENVELOPE_KEYS = new Set(['version', 'entries']);

export function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function hasExactAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(obj);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

export type ParsedRegistryEnvelope<T> =
  | { readonly corrupted: false; readonly entries: readonly T[] }
  | { readonly corrupted: true; readonly entries: readonly [] };

/**
 * Reads and strictly validates a `{ version: 1, entries: T[] }` JSON envelope from
 * `SafeStorage`, failing closed with `{ corrupted: true }` on malformed payloads or
 * duplicate identifiers.
 */
export function readVersionedRegistryEnvelope<T>(
  storage: SafeStorage,
  storageKey: string,
  maxEntries: number,
  isValidEntry: (item: unknown) => item is T,
  dedupKey?: (entry: T) => string,
): ParsedRegistryEnvelope<T> {
  const raw = storage.getItem(storageKey);
  if (raw === null || raw === '') {
    return { corrupted: false, entries: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { corrupted: true, entries: [] };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { corrupted: true, entries: [] };
  }
  const obj = parsed as Record<string, unknown>;
  if (
    !hasExactAllowedKeys(obj, ALLOWED_ENVELOPE_KEYS) ||
    obj['version'] !== 1 ||
    !Array.isArray(obj['entries'])
  ) {
    return { corrupted: true, entries: [] };
  }

  const rawEntries = obj['entries'] as unknown[];
  if (rawEntries.length > maxEntries) {
    return { corrupted: true, entries: [] };
  }

  const seenKeys = dedupKey ? new Set<string>() : null;
  const entries: T[] = [];
  for (const item of rawEntries) {
    if (!isValidEntry(item)) {
      return { corrupted: true, entries: [] };
    }
    if (dedupKey && seenKeys) {
      const k = dedupKey(item);
      if (seenKeys.has(k)) {
        return { corrupted: true, entries: [] };
      }
      seenKeys.add(k);
    }
    entries.push(item);
  }

  return { corrupted: false, entries };
}

export function writeVersionedRegistryEnvelope<T>(
  storage: SafeStorage,
  storageKey: string,
  entries: readonly T[],
  maxEntries: number,
  removeWhenEmpty = true,
): boolean {
  if (entries.length > maxEntries) {
    return false;
  }
  if (removeWhenEmpty && entries.length === 0) {
    return storage.removeItem(storageKey);
  }
  try {
    return storage.setItem(storageKey, JSON.stringify({ version: 1, entries }));
  } catch {
    return false;
  }
}
