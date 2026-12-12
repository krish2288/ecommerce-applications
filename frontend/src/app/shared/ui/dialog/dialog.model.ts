import { DIALOG_DATA } from '@angular/cdk/dialog';
import { InjectionToken } from '@angular/core';

export type DialogSize = 'sm' | 'md' | 'lg';
export type DialogRole = 'dialog' | 'alertdialog';

export interface BrevikDialogConfig<D = unknown> {
  readonly data?: D;
  readonly size?: DialogSize;
  readonly role?: DialogRole;
  readonly ariaLabel?: string;
  readonly ariaLabelledBy?: string;
  readonly ariaDescribedBy?: string;
  readonly disableClose?: boolean;
  readonly autoFocus?: 'first-tabbable' | 'dialog' | 'first-heading' | string | boolean;
  readonly restoreFocus?: boolean | HTMLElement;
  readonly closeOnNavigation?: boolean;
  readonly panelClass?: string | readonly string[];
}

export const BREVIK_DIALOG_DATA: InjectionToken<unknown> = DIALOG_DATA;
