import { CdkDialogContainer } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, input, OnInit, output } from '@angular/core';
import { Icon } from '../icon/icon';
import { createControlId } from '../internal/form-control-state';

@Component({
  selector: 'app-dialog',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dialog-container.html',
  styleUrl: './dialog-container.scss',
})
export class DialogLayout implements OnInit {
  private readonly cdkContainer = inject(CdkDialogContainer, { optional: true });

  readonly title = input.required<string>();
  readonly description = input<string | null>(null);
  readonly showClose = input<boolean>(true);
  readonly closeDisabled = input<boolean>(false);
  readonly closeLabel = input<string>('Close dialog');

  readonly closeRequested = output<void>();

  protected readonly titleId = createControlId('brevik-dialog-title');
  protected readonly descId = createControlId('brevik-dialog-desc');

  ngOnInit(): void {
    if (this.cdkContainer) {
      this.cdkContainer._addAriaLabelledBy(this.titleId);
    }
  }

  protected handleCloseClick(): void {
    if (this.closeDisabled()) {
      return;
    }
    this.closeRequested.emit();
  }
}
