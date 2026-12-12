import { DOCUMENT } from '@angular/core';
import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { AuthStore } from '../auth/auth.store';
import { API_GATEWAY_CONFIG, isPublicAuthGatewayRequest } from '../config/api.config';
import { mapHttpErrorToApiError } from '../errors/api-error.mapper';

/**
 * Centralized functional HTTP error interceptor.
 * Normalizes transport & backend errors without automatic mutation retries,
 * preserves login 401s as form errors, avoids clearing sessions on 403/404,
 * and expires stale sessions safely using `sessionEpoch` comparison.
 */
export const errorInterceptor: HttpInterceptorFn = (req, next) => {
  const apiConfig = inject(API_GATEWAY_CONFIG);
  const authStore = inject(AuthStore);
  const document = inject(DOCUMENT, { optional: true });
  const documentOrigin = document?.location?.origin;

  const isPublicAuth = isPublicAuthGatewayRequest(
    req.url,
    req.method,
    apiConfig,
    documentOrigin,
  );
  const capturedEpoch = authStore.sessionEpoch();
  const hadAuthHeader = req.headers.has('Authorization');

  return next(req).pipe(
    catchError((error: unknown) => {
      const apiError = mapHttpErrorToApiError(error);

      if (apiError.status === 401 && !isPublicAuth && (hadAuthHeader || authStore.isAuthenticated())) {
        authStore.expireSessionIfEpochMatches(capturedEpoch);
      }

      return throwError(() => apiError);
    }),
  );
};
