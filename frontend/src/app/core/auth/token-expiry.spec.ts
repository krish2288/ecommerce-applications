import { isTokenExpired, parseJwtClaims } from './token-expiry';

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return globalThis
    .btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function buildJwt(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: 'none', typ: 'JWT' }): string {
  return `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(JSON.stringify(payload))}.test-sig`;
}

describe('token-expiry', () => {
  it('parses valid JWT claims with normalized role and numeric subject', () => {
    const exp = 2_000_000_000;
    const iat = 1_999_990_000;
    const token = buildJwt({
      sub: '42',
      email: 'alice@example.com',
      role: 'admin',
      exp,
      iat,
    });

    expect(parseJwtClaims(token)).toEqual({
      sub: '42',
      email: 'alice@example.com',
      role: 'ADMIN',
      exp,
      iat,
    });
  });

  it('rejects malformed JWT formats, non-numeric subjects, unsupported roles, and invalid exp', () => {
    expect(parseJwtClaims(null)).toBeNull();
    expect(parseJwtClaims('')).toBeNull();
    expect(parseJwtClaims('not-a-jwt')).toBeNull();
    expect(parseJwtClaims('a.b')).toBeNull();
    expect(parseJwtClaims('invalid!.payload.sig')).toBeNull();
    expect(parseJwtClaims(buildJwt({ sub: 'abc', email: 'a@b.com', role: 'CUSTOMER', exp: 9999999999 }))).toBeNull();
    expect(parseJwtClaims(buildJwt({ sub: '12', email: '', role: 'CUSTOMER', exp: 9999999999 }))).toBeNull();
    expect(parseJwtClaims(buildJwt({ sub: '12', email: 'a@b.com', role: 'SUPERUSER', exp: 9999999999 }))).toBeNull();
    expect(parseJwtClaims(buildJwt({ sub: '12', email: 'a@b.com', role: 'CUSTOMER', exp: 0 }))).toBeNull();
  });

  it('evaluates expiration cleanly with configurable clock skew', () => {
    const expSeconds = 1_700_000_000;
    const token = buildJwt({
      sub: '7',
      email: 'buyer@example.com',
      role: 'CUSTOMER',
      exp: expSeconds,
    });

    const expMs = expSeconds * 1000;
    expect(isTokenExpired(token, expMs - 10_000, 5_000)).toBe(false);
    expect(isTokenExpired(token, expMs - 5_000, 5_000)).toBe(true);
    expect(isTokenExpired(token, expMs + 1_000, 0)).toBe(true);
    expect(isTokenExpired('malformed.token.value', expMs)).toBe(true);
  });
});
