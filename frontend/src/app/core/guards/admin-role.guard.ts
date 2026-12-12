import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthStore } from '../auth/auth.store';
import { createLoginRedirectUrlTree, GUARD_REDIRECT_CONFIG } from './auth.guard';

/**
 * Functional UI guard requiring `ADMIN` role claims.
 * Note: client-side role checks govern UI navigation only; backend Gateway & service
 * endpoints remain the authoritative security enforcement boundary.
 */
export const adminRoleGuard: CanActivateFn = (_route, state) => {
  const authStore = inject(AuthStore);
  const router = inject(Router);
  const redirects = inject(GUARD_REDIRECT_CONFIG);

  if (authStore.isInitializing()) {
    authStore.initializeSession();
  }

  if (authStore.getValidToken() === null) {
    return createLoginRedirectUrlTree(router, state.url, redirects.loginPath);
  }

  if (authStore.isAdmin()) {
    return true;
  }

  return router.createUrlTree([redirects.forbiddenPath]);
};
