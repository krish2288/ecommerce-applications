import { inject, InjectionToken } from '@angular/core';
import { CanDeactivateFn } from '@angular/router';
import { Observable } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';

export interface CanDeactivateAccountForm {
  confirmDeactivateWhenDirty?: () => boolean | Observable<boolean>;
}

/**
 * Signal token provided by `AccountLayout` so embedded pages avoid rendering
 * duplicate breadcrumbs or redundant navigation sidebars.
 */
export const IN_ACCOUNT_SHELL = new InjectionToken<boolean>('IN_ACCOUNT_SHELL', {
  providedIn: 'root',
  factory: () => false,
});

/**
 * Protects `/account/profile` transitions across AccountLayout links and browser
 * history when the customer has unsaved profile edits while remaining authenticated.
 */
export const profileUnsavedGuard: CanDeactivateFn<CanDeactivateAccountForm> = (component) => {
  const authStore = inject(AuthStore);
  if (!authStore.isAuthenticated()) {
    return true;
  }
  if (typeof component?.confirmDeactivateWhenDirty === 'function') {
    return component.confirmDeactivateWhenDirty();
  }
  return true;
};
