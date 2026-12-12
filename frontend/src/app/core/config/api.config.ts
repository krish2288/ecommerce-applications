import { InjectionToken, Provider } from '@angular/core';
import { environment } from '../../../environments/environment';

export interface ApiGatewayConfig {
  readonly baseUrl: string;
  readonly apiPrefix: string;
}

export const DEFAULT_API_PREFIX = '/api';

export function normalizeGatewayBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed === '' || trimmed === '/') {
    return '';
  }
  if (trimmed.startsWith('//') || trimmed.includes('\\')) {
    throw new Error(`Invalid API Gateway URL: "${rawUrl}"`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Malformed API Gateway URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported API Gateway protocol: ${parsed.protocol}`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('API Gateway URL must not contain embedded credentials');
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('API Gateway URL must not contain query or hash fragments');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function normalizeApiPrefix(rawPrefix: string): string {
  const trimmed = rawPrefix.trim();
  if (trimmed === '' || trimmed === '/') {
    return '';
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const clean = withLeading.replace(/\/+$/, '');
  if (clean.includes('..') || clean.includes('\\') || clean.includes('//')) {
    throw new Error(`Invalid API prefix: "${rawPrefix}"`);
  }
  return clean;
}

export const API_GATEWAY_CONFIG = new InjectionToken<ApiGatewayConfig>('API_GATEWAY_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    baseUrl: normalizeGatewayBaseUrl(environment.apiGatewayUrl),
    apiPrefix: normalizeApiPrefix(environment.apiPrefix),
  }),
});

export function provideApiGatewayConfig(config: Partial<ApiGatewayConfig>): Provider {
  const baseUrl = normalizeGatewayBaseUrl(config.baseUrl ?? environment.apiGatewayUrl);
  const apiPrefix = normalizeApiPrefix(config.apiPrefix ?? environment.apiPrefix);
  return {
    provide: API_GATEWAY_CONFIG,
    useValue: { baseUrl, apiPrefix },
  };
}

/**
 * Joins an API endpoint cleanly onto the configured Gateway URL + `/api` prefix.
 * Rejects external origins, non-HTTP schemes, protocol-relative URLs, and path traversal.
 */
export function resolveGatewayUrl(endpoint: string, config: ApiGatewayConfig): string {
  const raw = endpoint.trim();
  if (raw === '' || raw.includes('\\') || /[\u0000-\u001F\u007F]/.test(raw)) {
    throw new Error('API endpoint must be a non-empty safe path');
  }
  if (raw.startsWith('//')) {
    throw new Error(`Protocol-relative API URL rejected: "${endpoint}"`);
  }

  const baseUrl = normalizeGatewayBaseUrl(config.baseUrl);
  const apiPrefix = normalizeApiPrefix(config.apiPrefix);

  // Absolute URL given: allow ONLY if origin matches configured Gateway baseUrl and path stays within apiPrefix.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`Malformed API request URL: "${endpoint}"`);
    }
    if (baseUrl === '') {
      throw new Error(`External absolute URL rejected under relative Gateway mode: "${parsed.origin}"`);
    }
    const baseParsed = new URL(baseUrl);
    if (parsed.origin !== baseParsed.origin) {
      throw new Error(`Untrusted external API origin rejected: "${parsed.origin}"`);
    }
    if (!hasPrefixBoundary(parsed.pathname, `${baseParsed.pathname.replace(/\/+$/, '')}${apiPrefix}`)) {
      throw new Error(`Non-API Gateway path rejected: "${parsed.pathname}"`);
    }
    return parsed.toString();
  }

  const cleanRel = raw.startsWith('/') ? raw : `/${raw}`;
  const pathPart = cleanRel.split(/[?#]/, 1)[0];
  if (pathPart.split('/').some((seg) => seg === '..')) {
    throw new Error(`Path traversal rejected in API endpoint: "${endpoint}"`);
  }

  const finalPath =
    apiPrefix !== '' && hasPrefixBoundary(cleanRel.split(/[?#]/, 1)[0], apiPrefix)
      ? cleanRel
      : `${apiPrefix}${cleanRel}`;

  return `${baseUrl}${finalPath}`;
}

/**
 * Determines whether a request URL targets the explicitly configured Gateway origin
 * AND lies strictly beneath the configured `/api` prefix boundary.
 */
export function isTrustedGatewayApiRequest(
  requestUrl: string,
  config: ApiGatewayConfig,
  documentOrigin?: string,
): boolean {
  const raw = requestUrl.trim();
  if (raw === '' || raw.startsWith('//') || raw.includes('\\')) {
    return false;
  }

  const baseUrl = normalizeGatewayBaseUrl(config.baseUrl);
  const apiPrefix = normalizeApiPrefix(config.apiPrefix);
  const effectiveOrigin = baseUrl !== '' ? new URL(baseUrl).origin : documentOrigin;
  if (!effectiveOrigin) {
    return false;
  }

  let resolved: URL;
  try {
    resolved = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)
      ? new URL(raw)
      : new URL(raw.startsWith('/') ? raw : `/${raw}`, effectiveOrigin);
  } catch {
    return false;
  }

  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return false;
  }
  if (resolved.origin !== effectiveOrigin) {
    return false;
  }
  if (resolved.pathname.split('/').some((seg) => seg === '..')) {
    return false;
  }

  const basePath = baseUrl !== '' ? new URL(baseUrl).pathname.replace(/\/+$/, '') : '';
  const expectedPrefix = `${basePath}${apiPrefix}`;
  return hasPrefixBoundary(resolved.pathname, expectedPrefix);
}

function hasPrefixBoundary(pathname: string, prefix: string): boolean {
  if (prefix === '') {
    return pathname.startsWith('/');
  }
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

const PUBLIC_AUTH_ENDPOINT_SUFFIXES = ['/auth/login', '/auth/register'] as const;

/**
 * Identifies public login/registration requests targeting the configured Gateway origin,
 * where Bearer tokens must NOT be attached and HTTP 401 maps to form-level errors.
 */
export function isPublicAuthGatewayRequest(
  requestUrl: string,
  method: string,
  config: ApiGatewayConfig,
  documentOrigin?: string,
): boolean {
  if (method.toUpperCase() !== 'POST') {
    return false;
  }
  if (!isTrustedGatewayApiRequest(requestUrl, config, documentOrigin)) {
    return false;
  }

  const baseUrl = normalizeGatewayBaseUrl(config.baseUrl);
  const apiPrefix = normalizeApiPrefix(config.apiPrefix);
  const effectiveOrigin = baseUrl !== '' ? new URL(baseUrl).origin : documentOrigin;
  if (!effectiveOrigin) {
    return false;
  }

  const resolved = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(requestUrl.trim())
    ? new URL(requestUrl.trim())
    : new URL(
        requestUrl.trim().startsWith('/') ? requestUrl.trim() : `/${requestUrl.trim()}`,
        effectiveOrigin,
      );
  const basePath = baseUrl !== '' ? new URL(baseUrl).pathname.replace(/\/+$/, '') : '';
  return PUBLIC_AUTH_ENDPOINT_SUFFIXES.some(
    (suffix) => resolved.pathname === `${basePath}${apiPrefix}${suffix}`,
  );
}
