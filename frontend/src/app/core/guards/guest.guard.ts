import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthStore } from '../auth/auth.store';
import { sanitizeReturnUrl } from '../utils/safe-return-url';
import { GUARD_REDIRECT_CONFIG } from './auth.guard';

/**
 * Functional guest-only route guard preventing authenticated users from staying
 * on sign-in or registration screens and redirecting them cleanly via sanitized `returnUrl`.
 */
export const guestGuard: CanActivateFn = (route) => {
  const authStore = inject(AuthStore);
  const router = inject(Router);
  const redirects = inject(GUARD_REDIRECT_CONFIG);

  if (authStore.isInitializing()) {
    authStore.initializeSession();
  }

  if (authStore.getValidToken() === null) {
    return true;
  }

  const rawReturnUrl = route.queryParams?.['returnUrl'];
  const safeTarget = sanitizeReturnUrl(
    typeof rawReturnUrl === 'string' ? rawReturnUrl : null,
    redirects.authenticatedHomePath,
  );
  return router.parseUrl(safeTarget);
};
