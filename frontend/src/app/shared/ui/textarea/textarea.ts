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
  selector: 'app-textarea',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './textarea.html',
  styleUrl: './textarea.scss',
})
export class Textarea implements ControlValueAccessor, OnInit {
  private readonly ngControl = inject(NgControl, { optional: true, self: true });
  private readonly destroyRef = inject(DestroyRef);

  readonly label = input<string | null>(null);
  readonly placeholder = input<string>('');
  readonly rows = input<number>(4);
  readonly maxLength = input<number | null>(null);
  readonly showCount = input<boolean>(false);
  readonly name = input<string | null>(null);
  readonly hint = input<string | null>(null);
  readonly error = input<string | null>(null);
  readonly required = input<boolean>(false);
  readonly readonly = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly showErrorsOnDirty = input<boolean>(false);
  readonly value = input<string>('');

  readonly valueChange = output<string>();
  readonly blurred = output<FocusEvent>();

  readonly controlId = createControlId('brevik-textarea');
  protected readonly hintId = `${this.controlId}-hint`;
  protected readonly errorId = `${this.controlId}-error`;
  protected readonly countId = `${this.controlId}-count`;

  protected readonly currentValue = signal('');
  protected readonly cvaDisabled = signal(false);
  private readonly controlStateTick = signal(0);

  private onChange: (val: string) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  constructor() {
    if (this.ngControl) {
      this.ngControl.valueAccessor = this;
    }

    effect(() => {
      if (!this.ngControl) {
        this.currentValue.set(this.value() ?? '');
      }
    });
  }

  ngOnInit(): void {
    observeNgControlState(this.ngControl, this.destroyRef, () => {
      this.controlStateTick.update((n) => n + 1);
    });
  }

  protected readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());
  protected readonly charCount = computed(() => this.currentValue().length);
  protected readonly isCounterVisible = computed(
    () => this.showCount() || (this.maxLength() !== null && this.maxLength()! > 0),
  );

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
    if (this.isCounterVisible()) {
      ids.push(this.countId);
    }
    if (this.visibleError()) {
      ids.push(this.errorId);
    }
    return ids.length > 0 ? ids.join(' ') : null;
  });

  writeValue(value: string | null): void {
    this.currentValue.set(value === null || value === undefined ? '' : String(value));
  }

  registerOnChange(fn: (val: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.cvaDisabled.set(isDisabled);
  }

  protected handleInput(event: Event): void {
    const target = event.target as HTMLTextAreaElement;
    const nextVal = target.value;
    this.currentValue.set(nextVal);
    this.onChange(nextVal);
    this.valueChange.emit(nextVal);
  }

  protected handleBlur(event: FocusEvent): void {
    this.onTouched();
    this.controlStateTick.update((n) => n + 1);
    this.blurred.emit(event);
  }
}
