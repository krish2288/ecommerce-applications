import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { DialogService } from '../dialog/dialog.service';
import { ConfirmDialog } from './confirm-dialog';
import { ConfirmDialogOptions } from './confirm-dialog.model';

@Injectable({ providedIn: 'root' })
export class ConfirmDialogService {
  private readonly dialog = inject(DialogService);

  confirm(options: ConfirmDialogOptions): Observable<boolean> {
    const isDestructive = options.variant === 'destructive';
    const ref = this.dialog.open<boolean, ConfirmDialogOptions>(ConfirmDialog, {
      data: options,
      size: 'sm',
      role: 'alertdialog',
      // For destructive confirmations, focus falls cleanly on the first interactive
      // dialog button (Cancel, before the danger Confirm button in DOM order).
      autoFocus: isDestructive ? '.ui-confirm-dialog__actions app-button:first-child button' : 'first-tabbable',
    });

    return ref.closed$.pipe(map((result) => result === true));
  }
}
