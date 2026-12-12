import { HttpErrorResponse } from '@angular/common/http';
import { ApiResponse } from '../api/api-response.model';
import { ApiError, ApiErrorKind } from './api-error.model';

const DEFAULT_MESSAGES: Record<ApiErrorKind, string> = {
  NETWORK: 'Unable to reach the server. Check your connection and try again.',
  VALIDATION: 'Some submitted fields require correction.',
  UNAUTHORIZED: 'Authentication is required. Please sign in again.',
  FORBIDDEN: 'You do not have permission to access this resource.',
  NOT_FOUND: 'The requested resource was not found.',
  CONFLICT: 'The request conflicts with the current resource state.',
  RATE_LIMITED: 'Too many requests. Please wait a moment before retrying.',
  SERVER: 'An unexpected server error occurred. Please try again later.',
  GATEWAY: 'The service or API Gateway is temporarily unavailable.',
  API_FAILURE: 'The request could not be completed.',
  UNKNOWN: 'An unexpected error occurred.',
};

interface BackendErrorShape {
  readonly success?: unknown;
  readonly message?: unknown;
  readonly errorCode?: unknown;
  readonly data?: unknown;
  readonly timestamp?: unknown;
  readonly path?: unknown;
  readonly requestId?: unknown;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Strips potentially unsafe markup and avoids leaking stack traces, JDBC details,
 * or raw bearer tokens from error text surfaced to feature UIs.
 */
function sanitizeErrorMessage(raw: string | null, fallback: string): string {
  if (!raw) {
    return fallback;
  }
  const stripped = raw.replace(/<[^>]*>/g, '').trim();
  if (
    stripped === '' ||
    /\b(Exception|NullPointerException|SQLException|org\.springframework|java\.lang\.|at\s+[\w.$]+\()/i.test(
      stripped,
    ) ||
    /\bBearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/i.test(stripped)
  ) {
    return fallback;
  }
  return stripped.length > 300 ? `${stripped.slice(0, 297)}...` : stripped;
}

function extractFieldErrors(data: unknown): Readonly<Record<string, string>> | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null;
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(data)) {
    if (typeof val === 'string' && val.trim() !== '') {
      result[key] = sanitizeErrorMessage(val, 'Invalid value');
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

function classifyHttpStatus(status: number): ApiErrorKind {
  if (status === 0) return 'NETWORK';
  if (status === 400) return 'VALIDATION';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 502 || status === 503 || status === 504) return 'GATEWAY';
  if (status >= 500) return 'SERVER';
  if (status >= 400) return 'API_FAILURE';
  return 'UNKNOWN';
}

export function mapHttpErrorToApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }

  if (error instanceof HttpErrorResponse) {
    const kind = classifyHttpStatus(error.status);
    const body =
      typeof error.error === 'object' && error.error !== null
        ? (error.error as BackendErrorShape)
        : null;

    const headerReqId = asNonEmptyString(error.headers?.get('X-Request-Id'));
    const bodyReqId = body ? asNonEmptyString(body.requestId) : null;
    const errorCode = body ? asNonEmptyString(body.errorCode) : null;
    const rawMsg = body ? asNonEmptyString(body.message) : null;
    const fieldErrors = kind === 'VALIDATION' && body ? extractFieldErrors(body.data) : null;

    return new ApiError({
      kind,
      status: error.status,
      errorCode,
      message: sanitizeErrorMessage(rawMsg, DEFAULT_MESSAGES[kind]),
      fieldErrors,
      requestId: headerReqId ?? bodyReqId,
      timestamp: body ? asNonEmptyString(body.timestamp) : null,
      path: body ? asNonEmptyString(body.path) : null,
      isNetworkError: error.status === 0,
    });
  }

  if (error instanceof Error) {
    return new ApiError({
      kind: 'UNKNOWN',
      status: 0,
      errorCode: null,
      message: sanitizeErrorMessage(error.message, DEFAULT_MESSAGES.UNKNOWN),
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: null,
      isNetworkError: false,
    });
  }

  return new ApiError({
    kind: 'UNKNOWN',
    status: 0,
    errorCode: null,
    message: DEFAULT_MESSAGES.UNKNOWN,
    fieldErrors: null,
    requestId: null,
    timestamp: null,
    path: null,
    isNetworkError: false,
  });
}

export function mapUnsuccessfulEnvelope<T>(
  envelope: ApiResponse<T>,
  status: number,
  requestId: string | null,
): ApiError {
  const kind = status >= 400 ? classifyHttpStatus(status) : 'API_FAILURE';
  const fieldErrors = extractFieldErrors(envelope.data);
  return new ApiError({
    kind,
    status,
    errorCode: asNonEmptyString(envelope.errorCode),
    message: sanitizeErrorMessage(asNonEmptyString(envelope.message), DEFAULT_MESSAGES[kind]),
    fieldErrors,
    requestId: requestId ?? asNonEmptyString(envelope.requestId),
    timestamp: asNonEmptyString(envelope.timestamp),
    path: asNonEmptyString(envelope.path),
    isNetworkError: false,
  });
}
