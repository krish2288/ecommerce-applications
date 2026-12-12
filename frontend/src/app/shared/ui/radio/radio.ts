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

export interface RadioOption<T extends string | number = string> {
  readonly label: string;
  readonly value: T;
  readonly description?: string;
  readonly disabled?: boolean;
}

export type RadioOrientation = 'vertical' | 'horizontal';

@Component({
  selector: 'app-radio',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './radio.html',
  styleUrl: './radio.scss',
})
export class Radio<T extends string | number = string> implements ControlValueAccessor, OnInit {
  private readonly ngControl = inject(NgControl, { optional: true, self: true });
  private readonly destroyRef = inject(DestroyRef);

  readonly options = input.required<readonly RadioOption<T>[]>();
  readonly label = input<string | null>(null);
  readonly name = input<string | null>(null);
  readonly orientation = input<RadioOrientation>('vertical');
  readonly hint = input<string | null>(null);
  readonly error = input<string | null>(null);
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly showErrorsOnDirty = input<boolean>(false);
  readonly value = input<T | null>(null);

  readonly valueChange = output<T>();

  readonly groupId = createControlId('brevik-radio');
  protected readonly legendId = `${this.groupId}-legend`;
  protected readonly hintId = `${this.groupId}-hint`;
  protected readonly errorId = `${this.groupId}-error`;

  protected readonly selectedValue = signal<T | null>(null);
  protected readonly cvaDisabled = signal(false);
  private readonly controlStateTick = signal(0);

  private onChange: (val: T) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  constructor() {
    if (this.ngControl) {
      this.ngControl.valueAccessor = this;
    }

    effect(() => {
      if (!this.ngControl) {
        this.selectedValue.set(this.value());
      }
    });
  }

  ngOnInit(): void {
    observeNgControlState(this.ngControl, this.destroyRef, () => {
      this.controlStateTick.update((n) => n + 1);
    });
  }

  protected readonly resolvedName = computed(() => this.name()?.trim() || this.groupId);
  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());

  protected readonly visibleError = computed(() => {
    this.controlStateTick();
    return resolveVisibleControlError(
      this.error(),
      this.ngControl?.control,
      this.showErrorsOnDirty(),
      this.label() ?? undefined,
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

  writeValue(value: T | null): void {
    this.selectedValue.set(value === undefined ? null : value);
  }

  registerOnChange(fn: (val: T) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.cvaDisabled.set(isDisabled);
  }

  protected isSelected(optValue: T): boolean {
    return this.selectedValue() === optValue;
  }

  protected handleSelection(option: RadioOption<T>): void {
    if (this.isDisabled() || option.disabled) {
      return;
    }
    this.selectedValue.set(option.value);
    this.onChange(option.value);
    this.onTouched();
    this.controlStateTick.update((n) => n + 1);
    this.valueChange.emit(option.value);
  }

  protected handleBlur(): void {
    this.onTouched();
    this.controlStateTick.update((n) => n + 1);
  }
}
