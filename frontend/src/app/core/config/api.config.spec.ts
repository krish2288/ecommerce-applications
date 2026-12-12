import {
  ApiGatewayConfig,
  isPublicAuthGatewayRequest,
  isTrustedGatewayApiRequest,
  normalizeApiPrefix,
  normalizeGatewayBaseUrl,
  resolveGatewayUrl,
} from './api.config';

describe('api.config', () => {
  const devConfig: ApiGatewayConfig = {
    baseUrl: 'http://localhost:8080',
    apiPrefix: '/api',
  };

  const relativeProdConfig: ApiGatewayConfig = {
    baseUrl: '',
    apiPrefix: '/api',
  };

  describe('normalizeGatewayBaseUrl & normalizeApiPrefix', () => {
    it('strips trailing slashes on valid HTTP/HTTPS base URLs and preserves same-origin empty string', () => {
      expect(normalizeGatewayBaseUrl('http://localhost:8080///')).toBe('http://localhost:8080');
      expect(normalizeGatewayBaseUrl('https://shop.example.com/gateway/')).toBe(
        'https://shop.example.com/gateway',
      );
      expect(normalizeGatewayBaseUrl('')).toBe('');
      expect(normalizeGatewayBaseUrl('/')).toBe('');
      expect(normalizeApiPrefix('api/')).toBe('/api');
    });

    it('rejects malformed URLs, credentials, non-HTTP schemes, protocol-relative URLs, and prefixes with traversal', () => {
      expect(() => normalizeGatewayBaseUrl('ftp://localhost:8080')).toThrow();
      expect(() => normalizeGatewayBaseUrl('https://user:pass@localhost:8080')).toThrow();
      expect(() => normalizeGatewayBaseUrl('//localhost:8080')).toThrow();
      expect(() => normalizeGatewayBaseUrl('http://localhost:8080?x=1')).toThrow();
      expect(() => normalizeApiPrefix('/api/../admin')).toThrow();
    });
  });

  describe('resolveGatewayUrl', () => {
    it('normalizes relative endpoints cleanly with single /api prefix', () => {
      expect(resolveGatewayUrl('/auth/login', devConfig)).toBe(
        'http://localhost:8080/api/auth/login',
      );
      expect(resolveGatewayUrl('users/me', devConfig)).toBe('http://localhost:8080/api/users/me');
      expect(resolveGatewayUrl('/api/orders?page=0&size=20', devConfig)).toBe(
        'http://localhost:8080/api/orders?page=0&size=20',
      );
      expect(resolveGatewayUrl('/api/products', relativeProdConfig)).toBe('/api/products');
    });

    it('allows same-origin Gateway absolute API URLs and rejects external or non-API targets', () => {
      expect(resolveGatewayUrl('http://localhost:8080/api/users/me', devConfig)).toBe(
        'http://localhost:8080/api/users/me',
      );
      expect(() => resolveGatewayUrl('https://evil.com/api/users/me', devConfig)).toThrow();
      expect(() => resolveGatewayUrl('http://localhost:8081/api/users/me', devConfig)).toThrow();
      expect(() =>
        resolveGatewayUrl('http://localhost:8080.evil.com/api/users/me', devConfig),
      ).toThrow();
      expect(() => resolveGatewayUrl('http://localhost:8080/assets/logo.svg', devConfig)).toThrow();
      expect(() => resolveGatewayUrl('//evil.com/api/users/me', devConfig)).toThrow();
      expect(() => resolveGatewayUrl('/users/../../etc/passwd', devConfig)).toThrow();
    });
  });

  describe('isTrustedGatewayApiRequest & isPublicAuthGatewayRequest', () => {
    it('accepts legitimate Gateway API URLs and rejects external, lookalike, or non-API URLs', () => {
      expect(isTrustedGatewayApiRequest('http://localhost:8080/api/users/me', devConfig)).toBe(
        true,
      );
      expect(isTrustedGatewayApiRequest('/api/orders/my', relativeProdConfig, 'https://shop.test')).toBe(
        true,
      );

      expect(isTrustedGatewayApiRequest('https://evil.example/api/users/me', devConfig)).toBe(
        false,
      );
      expect(
        isTrustedGatewayApiRequest('http://localhost:8080.attacker.com/api/users/me', devConfig),
      ).toBe(false);
      expect(isTrustedGatewayApiRequest('https://localhost:8080/api/users/me', devConfig)).toBe(
        false,
      );
      expect(isTrustedGatewayApiRequest('http://localhost:8081/api/users/me', devConfig)).toBe(
        false,
      );
      expect(isTrustedGatewayApiRequest('http://localhost:8080/assets/logo.svg', devConfig)).toBe(
        false,
      );
      expect(isTrustedGatewayApiRequest('http://localhost:8080/api-other/test', devConfig)).toBe(
        false,
      );
      expect(isTrustedGatewayApiRequest('//localhost:8080/api/users/me', devConfig)).toBe(false);
    });

    it('identifies POST /api/auth/login and POST /api/auth/register strictly as public auth requests', () => {
      expect(
        isPublicAuthGatewayRequest('http://localhost:8080/api/auth/login', 'POST', devConfig),
      ).toBe(true);
      expect(
        isPublicAuthGatewayRequest('http://localhost:8080/api/auth/register', 'POST', devConfig),
      ).toBe(true);
      expect(
        isPublicAuthGatewayRequest('http://localhost:8080/api/auth/login', 'GET', devConfig),
      ).toBe(false);
      expect(
        isPublicAuthGatewayRequest('http://localhost:8080/api/users/me', 'GET', devConfig),
      ).toBe(false);
      expect(
        isPublicAuthGatewayRequest('https://evil.com/api/auth/login', 'POST', devConfig),
      ).toBe(false);
    });
  });
});
