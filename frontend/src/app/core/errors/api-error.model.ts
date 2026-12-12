export type ApiErrorKind =
  | 'NETWORK'
  | 'VALIDATION'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'SERVER'
  | 'GATEWAY'
  | 'API_FAILURE'
  | 'UNKNOWN';

export interface ApiErrorDetails {
  readonly kind: ApiErrorKind;
  readonly status: number;
  readonly errorCode: string | null;
  readonly message: string;
  readonly fieldErrors: Readonly<Record<string, string>> | null;
  readonly requestId: string | null;
  readonly timestamp: string | null;
  readonly path: string | null;
  readonly isNetworkError: boolean;
}

export class ApiError extends Error implements ApiErrorDetails {
  readonly kind: ApiErrorKind;
  readonly status: number;
  readonly errorCode: string | null;
  readonly fieldErrors: Readonly<Record<string, string>> | null;
  readonly requestId: string | null;
  readonly timestamp: string | null;
  readonly path: string | null;
  readonly isNetworkError: boolean;

  constructor(details: ApiErrorDetails) {
    super(details.message);
    this.name = 'ApiError';
    this.kind = details.kind;
    this.status = details.status;
    this.errorCode = details.errorCode;
    this.fieldErrors = details.fieldErrors;
    this.requestId = details.requestId;
    this.timestamp = details.timestamp;
    this.path = details.path;
    this.isNetworkError = details.isNetworkError;
  }
}
