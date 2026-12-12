const AUTH_LOOP_PATHS = ['/auth/login', '/auth/register'];

/**
 * Validates and normalizes `returnUrl` parameters strictly to internal application paths.
 * Rejects external origins, protocol-relative `//` URLs, explicit schemes (`javascript:`,
 * `http:`, etc.), backslashes, control characters, and login/register loop targets.
 */
export function sanitizeReturnUrl(
  rawUrl: string | null | undefined,
  fallback = '/',
): string {
  const safeFallback = fallback.startsWith('/') && !fallback.startsWith('//') ? fallback : '/';
  if (typeof rawUrl !== 'string') {
    return safeFallback;
  }

  const trimmed = rawUrl.trim();
  if (trimmed === '' || /[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return safeFallback;
  }
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return safeFallback;
  }

  const pathBeforeQuery = trimmed.split(/[?#]/, 1)[0];
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathBeforeQuery) || pathBeforeQuery.includes(':')) {
    return safeFallback;
  }
  if (trimmed.includes('@')) {
    return safeFallback;
  }
  if (AUTH_LOOP_PATHS.some((p) => pathBeforeQuery === p || pathBeforeQuery.startsWith(`${p}/`))) {
    return safeFallback;
  }

  return trimmed;
}
