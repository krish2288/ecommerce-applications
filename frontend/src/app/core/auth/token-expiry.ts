import { DecodedJwtClaims, normalizeUserRole } from './auth.model';

const DEFAULT_CLOCK_SKEW_MS = 5_000;

function decodeBase64UrlUtf8(segment: string): string | null {
  if (!/^[A-Za-z0-9\-_]+$/.test(segment)) {
    return null;
  }
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4;
  if (padding === 1) {
    return null;
  }
  const padded = padding === 0 ? normalized : `${normalized}${'='.repeat(4 - padding)}`;

  try {
    const binary = globalThis.atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Decodes JWT payload claims strictly for client-side UX state and expiry checks.
 *
 * Security boundary: client-side JWT decoding NEVER validates cryptographic signatures
 * and MUST NOT be treated as authoritative authorization; Gateway & backend services verify signatures.
 */
export function parseJwtClaims(token: string | null | undefined): DecodedJwtClaims | null {
  if (typeof token !== 'string') {
    return null;
  }
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return null;
  }

  const headerJson = decodeBase64UrlUtf8(parts[0]);
  const payloadJson = decodeBase64UrlUtf8(parts[1]);
  if (!headerJson || !payloadJson) {
    return null;
  }

  let payload: Record<string, unknown>;
  try {
    JSON.parse(headerJson);
    const parsed = JSON.parse(payloadJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const sub = typeof payload['sub'] === 'string' ? payload['sub'].trim() : '';
  const email = typeof payload['email'] === 'string' ? payload['email'].trim() : '';
  const role = normalizeUserRole(typeof payload['role'] === 'string' ? payload['role'] : null);
  const exp = payload['exp'];
  const iat = payload['iat'];

  if (
    sub === '' ||
    !/^\d+$/.test(sub) ||
    email === '' ||
    role === null ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp) ||
    exp <= 0
  ) {
    return null;
  }

  return {
    sub,
    email,
    role,
    exp,
    iat: typeof iat === 'number' && Number.isFinite(iat) ? iat : null,
  };
}

export function isTokenExpired(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  clockSkewMs: number = DEFAULT_CLOCK_SKEW_MS,
): boolean {
  const claims = parseJwtClaims(token);
  if (!claims) {
    return true;
  }
  const expiresAtMs = claims.exp * 1000;
  return expiresAtMs - clockSkewMs <= nowMs;
}
