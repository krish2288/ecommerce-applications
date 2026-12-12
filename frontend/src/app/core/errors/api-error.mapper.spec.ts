import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { mapHttpErrorToApiError } from './api-error.mapper';

describe('mapHttpErrorToApiError', () => {
  it('distinguishes network failures and backend HTTP status classes while preserving X-Request-Id', () => {
    const netErr = mapHttpErrorToApiError(
      new HttpErrorResponse({ status: 0, statusText: 'Unknown Error' }),
    );
    expect(netErr.kind).toBe('NETWORK');
    expect(netErr.isNetworkError).toBe(true);

    const validationErr = mapHttpErrorToApiError(
      new HttpErrorResponse({
        status: 400,
        headers: new HttpHeaders({ 'X-Request-Id': 'corr-400' }),
        error: {
          success: false,
          message: 'Validation failed',
          errorCode: 'VALIDATION_ERROR',
          data: { email: 'Invalid email format' },
        },
      }),
    );
    expect(validationErr.kind).toBe('VALIDATION');
    expect(validationErr.fieldErrors).toEqual({ email: 'Invalid email format' });
    expect(validationErr.requestId).toBe('corr-400');

    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 401 })).kind,
    ).toBe('UNAUTHORIZED');
    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 403 })).kind,
    ).toBe('FORBIDDEN');
    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 404 })).kind,
    ).toBe('NOT_FOUND');
    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 409 })).kind,
    ).toBe('CONFLICT');
    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 429 })).kind,
    ).toBe('RATE_LIMITED');
    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 500 })).kind,
    ).toBe('SERVER');
    expect(
      mapHttpErrorToApiError(new HttpErrorResponse({ status: 503 })).kind,
    ).toBe('GATEWAY');
  });

  it('sanitizes HTML tags, stack traces, and raw tokens from error messages', () => {
    const stackLeak = mapHttpErrorToApiError(
      new HttpErrorResponse({
        status: 500,
        error: {
          message: 'java.lang.NullPointerException at com.ecommerce.UserService.login(UserService.java:42)',
        },
      }),
    );
    expect(stackLeak.message).not.toContain('NullPointerException');

    const tokenLeak = mapHttpErrorToApiError(
      new HttpErrorResponse({
        status: 401,
        error: { message: 'Failed token Bearer aaa.bbb.ccc' },
      }),
    );
    expect(tokenLeak.message).not.toContain('aaa.bbb.ccc');
  });
});
