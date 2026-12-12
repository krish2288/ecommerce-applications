import { inject, InjectionToken } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { AuthStore } from '../auth/auth.store';
import { sanitizeReturnUrl } from '../utils/safe-return-url';

export interface GuardRedirectConfig {
  readonly loginPath: string;
  readonly forbiddenPath: string;
  readonly authenticatedHomePath: string;
}

export const GUARD_REDIRECT_CONFIG = new InjectionToken<GuardRedirectConfig>(
  'GUARD_REDIRECT_CONFIG',
  {
    providedIn: 'root',
    factory: () => ({
      loginPath: '/auth/login',
      forbiddenPath: '/forbidden',
      authenticatedHomePath: '/',
    }),
  },
);

export function createLoginRedirectUrlTree(
  router: Router,
  attemptedUrl: string,
  loginPath: string,
): UrlTree {
  const safeReturnUrl = sanitizeReturnUrl(attemptedUrl, '/');
  return router.createUrlTree([loginPath], {
    queryParams: { returnUrl: safeReturnUrl },
  });
}

/**
 * Functional route guard requiring an active, non-expired client session.
 * Redirects unauthenticated visitors to `loginPath` with a sanitized `returnUrl`.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const authStore = inject(AuthStore);
  const router = inject(Router);
  const redirects = inject(GUARD_REDIRECT_CONFIG);

  if (authStore.isInitializing()) {
    authStore.initializeSession();
  }

  if (authStore.getValidToken() !== null) {
    return true;
  }

  return createLoginRedirectUrlTree(router, state.url, redirects.loginPath);
};
