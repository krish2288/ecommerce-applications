import { Observable } from 'rxjs';

export type ConfirmDialogVariant = 'standard' | 'destructive';

export interface ConfirmDialogOptions {
  readonly title: string;
  readonly message: string;
  readonly variant?: ConfirmDialogVariant;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  /**
   * Optional async hook executed upon confirm before resolving `true`.
   * Keeps UI loading/duplicate-click lock cleanly inside the dialog without
   * coupling shared UI directly to backend services.
   */
  readonly onConfirm?: () => void | Promise<void> | Observable<void>;
}
