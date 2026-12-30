/** Accept a positive safe integer or its decimal spelling. Trim whitespace, reject leading zeros. */
export function parsePositiveId(raw: unknown): number | null {
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!/^[1-9]\d*$/.test(text)) {
      return null;
    }
    raw = Number(text);
  }
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null;
}
