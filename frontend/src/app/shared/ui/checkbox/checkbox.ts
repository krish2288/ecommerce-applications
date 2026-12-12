import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { ControlValueAccessor, NgControl } from '@angular/forms';
import { Icon } from '../icon/icon';
import {
  createControlId,
  observeNgControlState,
  resolveVisibleControlError,
} from '../internal/form-control-state';

@Component({
  selector: 'app-checkbox',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkbox.html',
  styleUrl: './checkbox.scss',
})
export class Checkbox implements ControlValueAccessor, OnInit {
  private readonly ngControl = inject(NgControl, { optional: true, self: true });
  private readonly destroyRef = inject(DestroyRef);

  readonly label = input.required<string>();
  readonly hint = input<string | null>(null);
  readonly error = input<string | null>(null);
  readonly name = input<string | null>(null);
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly indeterminate = input<boolean>(false);
  readonly showErrorsOnDirty = input<boolean>(false);
  readonly checked = input<boolean>(false);

  readonly checkedChange = output<boolean>();

  readonly controlId = createControlId('brevik-checkbox');
  protected readonly hintId = `${this.controlId}-hint`;
  protected readonly errorId = `${this.controlId}-error`;

  protected readonly isChecked = signal(false);
  protected readonly cvaDisabled = signal(false);
  private readonly controlStateTick = signal(0);

  private onChange: (val: boolean) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  constructor() {
    if (this.ngControl) {
      this.ngControl.valueAccessor = this;
    }

    effect(() => {
      if (!this.ngControl) {
        this.isChecked.set(this.checked());
      }
    });
  }

  ngOnInit(): void {
    observeNgControlState(this.ngControl, this.destroyRef, () => {
      this.controlStateTick.update((n) => n + 1);
    });
  }

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());

  protected readonly visibleError = computed(() => {
    this.controlStateTick();
    return resolveVisibleControlError(
      this.error(),
      this.ngControl?.control,
      this.showErrorsOnDirty(),
      this.label(),
    );
  });

  protected readonly describedBy = computed(() => {
    const ids: string[] = [];
    if (this.hint()) {
      ids.push(this.hintId);
    }
    if (this.visibleError()) {
      ids.push(this.errorId);
    }
    return ids.length > 0 ? ids.join(' ') : null;
  });

  writeValue(value: boolean | null): void {
    this.isChecked.set(Boolean(value));
  }

  registerOnChange(fn: (val: boolean) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.cvaDisabled.set(isDisabled);
  }

  protected handleChange(event: Event): void {
    if (this.isDisabled()) {
      return;
    }
    const next = (event.target as HTMLInputElement).checked;
    this.isChecked.set(next);
    this.onChange(next);
    this.checkedChange.emit(next);
  }

  protected handleBlur(): void {
    this.onTouched();
    this.controlStateTick.update((n) => n + 1);
  }
}
