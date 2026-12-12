import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Icon, IconName, IconSize } from '../icon/icon';
import { Spinner, SpinnerSurface } from '../spinner/spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';
export type NativeButtonType = 'button' | 'submit' | 'reset';

@Component({
  selector: 'app-button',
  standalone: true,
  imports: [Icon, Spinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './button.html',
  styleUrl: './button.scss',
  host: {
    '[class.ui-btn-host--full]': 'fullWidth()',
  },
})
export class Button {
  readonly type = input<NativeButtonType>('button');
  readonly variant = input<ButtonVariant>('primary');
  readonly size = input<ButtonSize>('md');
  readonly fullWidth = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly loading = input<boolean>(false);
  readonly loadingLabel = input<string>('Submitting, please wait');
  readonly leadingIcon = input<IconName | null>(null);
  readonly trailingIcon = input<IconName | null>(null);
  readonly ariaLabel = input<string | null>(null);

  readonly pressed = output<MouseEvent>();

  protected readonly isBlocked = computed(() => this.disabled() || this.loading());

  protected readonly iconSize = computed<IconSize>(() =>
    this.size() === 'sm' ? 'xs' : 'sm',
  );

  protected readonly spinnerSurface = computed<SpinnerSurface>(() =>
    this.variant() === 'primary' || this.variant() === 'danger' ? 'dark' : 'light',
  );

  protected onNativeClick(event: MouseEvent): void {
    if (this.isBlocked()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.pressed.emit(event);
  }
}
