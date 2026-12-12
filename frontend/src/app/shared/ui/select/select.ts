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

export interface SelectOption<T extends string | number = string> {
  readonly label: string;
  readonly value: T;
  readonly disabled?: boolean;
}

@Component({
  selector: 'app-select',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './select.html',
  styleUrl: './select.scss',
})
export class Select<T extends string | number = string> implements ControlValueAccessor, OnInit {
  private readonly ngControl = inject(NgControl, { optional: true, self: true });
  private readonly destroyRef = inject(DestroyRef);

  readonly options = input.required<readonly SelectOption<T>[]>();
  readonly label = input<string | null>(null);
  readonly placeholder = input<string | null>(null);
  readonly allowEmpty = input<boolean>(false);
  readonly name = input<string | null>(null);
  readonly hint = input<string | null>(null);
  readonly error = input<string | null>(null);
  readonly required = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly showErrorsOnDirty = input<boolean>(false);
  readonly value = input<T | null>(null);

  readonly valueChange = output<T | null>();
  readonly blurred = output<FocusEvent>();

  readonly controlId = createControlId('brevik-select');
  protected readonly hintId = `${this.controlId}-hint`;
  protected readonly errorId = `${this.controlId}-error`;

  protected readonly selectedValue = signal<T | null>(null);
  protected readonly cvaDisabled = signal(false);
  private readonly controlStateTick = signal(0);

  private onChange: (val: T | null) => void = () => undefined;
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

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());

  protected readonly serializedValue = computed(() => {
    const val = this.selectedValue();
    return val === null || val === undefined ? '' : String(val);
  });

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

  registerOnChange(fn: (val: T | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.cvaDisabled.set(isDisabled);
  }

  protected handleChange(event: Event): void {
    const raw = (event.target as HTMLSelectElement).value;
    if (raw === '') {
      this.selectedValue.set(null);
      this.onChange(null);
      this.valueChange.emit(null);
      return;
    }

    const matched = this.options().find((opt) => String(opt.value) === raw);
    const nextVal = (matched ? matched.value : (raw as T));
    this.selectedValue.set(nextVal);
    this.onChange(nextVal);
    this.valueChange.emit(nextVal);
  }

  protected handleBlur(event: FocusEvent): void {
    this.onTouched();
    this.controlStateTick.update((n) => n + 1);
    this.blurred.emit(event);
  }
}
