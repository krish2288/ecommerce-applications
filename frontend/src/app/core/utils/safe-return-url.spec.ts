import { sanitizeReturnUrl } from './safe-return-url';

describe('sanitizeReturnUrl', () => {
  it('allows valid internal paths and query parameters', () => {
    expect(sanitizeReturnUrl('/catalog')).toBe('/catalog');
    expect(sanitizeReturnUrl('/catalog?categoryId=3&page=1')).toBe('/catalog?categoryId=3&page=1');
    expect(sanitizeReturnUrl('  /checkout  ')).toBe('/checkout');
  });

  it('rejects external URLs, protocol-relative URLs, explicit schemes, backslashes, and auth loop targets', () => {
    expect(sanitizeReturnUrl('https://evil.example/steal')).toBe('/');
    expect(sanitizeReturnUrl('http://localhost:4200/catalog')).toBe('/');
    expect(sanitizeReturnUrl('//evil.example/steal')).toBe('/');
    expect(sanitizeReturnUrl('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnUrl('/\\evil.example')).toBe('/');
    expect(sanitizeReturnUrl('/foo\r\nbar')).toBe('/');
    expect(sanitizeReturnUrl('/user@evil.example')).toBe('/');
    expect(sanitizeReturnUrl('/auth/login')).toBe('/');
    expect(sanitizeReturnUrl('/auth/register?next=/x')).toBe('/');
    expect(sanitizeReturnUrl(null, '/account')).toBe('/account');
  });
});
