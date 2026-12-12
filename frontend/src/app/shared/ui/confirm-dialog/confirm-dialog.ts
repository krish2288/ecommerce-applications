import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom, isObservable } from 'rxjs';
import { Button } from '../button/button';
import { DialogLayout } from '../dialog/dialog-container';
import { BrevikDialogRef } from '../dialog/dialog-ref';
import { BREVIK_DIALOG_DATA } from '../dialog/dialog.model';
import { Icon } from '../icon/icon';
import { ConfirmDialogOptions } from './confirm-dialog.model';

@Component({
  selector: 'app-confirm-dialog',
  standalone: true,
  imports: [DialogLayout, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './confirm-dialog.html',
  styleUrl: './confirm-dialog.scss',
})
export class ConfirmDialog {
  protected readonly dialogRef = inject(BrevikDialogRef<boolean>);
  protected readonly data = inject(BREVIK_DIALOG_DATA) as ConfirmDialogOptions;

  protected readonly loading = signal(false);
  protected readonly actionError = signal<string | null>(null);

  protected readonly isDestructive = computed(() => this.data.variant === 'destructive');
  protected readonly confirmLabel = computed(() => this.data.confirmLabel?.trim() || 'Confirm');
  protected readonly cancelLabel = computed(() => this.data.cancelLabel?.trim() || 'Cancel');

  protected cancel(): void {
    if (this.loading()) {
      return;
    }
    this.dialogRef.close(false);
  }

  protected async confirm(): Promise<void> {
    if (this.loading()) {
      return;
    }

    if (!this.data.onConfirm) {
      this.dialogRef.close(true);
      return;
    }

    this.loading.set(true);
    this.actionError.set(null);

    try {
      const outcome = this.data.onConfirm();
      if (isObservable(outcome)) {
        await firstValueFrom(outcome);
      } else if (outcome instanceof Promise) {
        await outcome;
      }
      this.loading.set(false);
      this.dialogRef.close(true);
    } catch {
      this.loading.set(false);
      this.actionError.set('Unable to complete confirmation. Please try again.');
    }
  }
}
