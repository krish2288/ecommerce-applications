import { DOCUMENT } from '@angular/core';
import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { AuthStore } from '../auth/auth.store';
import {
  API_GATEWAY_CONFIG,
  isPublicAuthGatewayRequest,
  isTrustedGatewayApiRequest,
} from '../config/api.config';

/**
 * Functional authentication interceptor that attaches `Authorization: Bearer <token>`
 * strictly to trusted, non-public API Gateway requests while preserving all existing headers.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const apiConfig = inject(API_GATEWAY_CONFIG);
  const authStore = inject(AuthStore);
  const document = inject(DOCUMENT, { optional: true });
  const documentOrigin = document?.location?.origin;

  if (!isTrustedGatewayApiRequest(req.url, apiConfig, documentOrigin)) {
    return next(req);
  }

  if (isPublicAuthGatewayRequest(req.url, req.method, apiConfig, documentOrigin)) {
    return next(req);
  }

  if (req.headers.has('Authorization')) {
    return next(req);
  }

  const token = authStore.getValidToken();
  if (!token) {
    return next(req);
  }

  return next(
    req.clone({
      setHeaders: {
        Authorization: `Bearer ${token}`,
      },
    }),
  );
};
