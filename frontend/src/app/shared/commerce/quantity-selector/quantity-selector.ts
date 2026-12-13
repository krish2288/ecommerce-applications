import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { Icon } from '../../ui/icon/icon';
import { createControlId } from '../../ui/internal/form-control-state';

const WHOLE_NUMBER_PATTERN = /^\d+$/;

export type QuantityCommitMode = 'instant' | 'explicit';

@Component({
  selector: 'app-quantity-selector',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './quantity-selector.html',
  styleUrl: './quantity-selector.scss',
})
export class QuantitySelector {
  readonly quantity = input<number>(1);
  readonly min = input<number>(1);
  readonly max = input<number | null>(null);
  readonly disabled = input<boolean>(false);
  readonly busy = input<boolean>(false);
  readonly commitMode = input<QuantityCommitMode>('instant');
  readonly label = input<string>('Quantity');
  readonly showMaxHint = input<boolean>(true);
  readonly externalError = input<string | null>(null);

  readonly quantityChange = output<number>();
  readonly validationError = output<string | null>();

  readonly inputId = createControlId('brevik-qty');
  readonly errorId = `${this.inputId}-error`;
  readonly hintId = `${this.inputId}-hint`;

  protected readonly draftText = signal('1');
  protected readonly localError = signal<string | null>(null);

  protected readonly visibleError = computed(
    () => this.localError() ?? this.externalError(),
  );

  protected readonly isDisabled = computed(() => this.disabled() || this.busy());

  protected readonly pendingExplicitUpdate = computed(() => {
    if (this.commitMode() !== 'explicit' || this.isDisabled() || this.localError()) {
      return false;
    }
    const parsed = this.parseValidDraft(this.draftText());
    if (parsed === null) {
      return false;
    }
    const maxVal = this.max();
    if (maxVal !== null && parsed > maxVal) {
      return false;
    }
    return parsed !== this.quantity();
  });

  protected readonly canDecrement = computed(() => {
    if (this.isDisabled()) {
      return false;
    }
    return this.quantity() > this.min();
  });

  protected readonly canIncrement = computed(() => {
    if (this.isDisabled()) {
      return false;
    }
    const maxVal = this.max();
    return maxVal === null || this.quantity() < maxVal;
  });

  protected readonly describedBy = computed(() => {
    const ids: string[] = [];
    if (this.showMaxHint() && this.max() !== null) {
      ids.push(this.hintId);
    }
    if (this.visibleError()) {
      ids.push(this.errorId);
    }
    return ids.length > 0 ? ids.join(' ') : null;
  });

  constructor() {
    effect(() => {
      const next = this.quantity();
      untracked(() => {
        if (!this.localError()) {
          this.draftText.set(String(next));
        }
      });
    });
  }

  protected decrement(): void {
    if (!this.canDecrement()) {
      return;
    }
    const minVal = this.min();
    const maxVal = this.max();
    const base = Math.min(maxVal ?? Infinity, this.quantity() - 1);
    const next = Math.max(minVal, base);
    this.commitValid(next);
  }

  protected increment(): void {
    if (!this.canIncrement()) {
      return;
    }
    const maxVal = this.max();
    const rawNext = this.quantity() + 1;
    const next = maxVal !== null ? Math.min(maxVal, rawNext) : rawNext;
    this.commitValid(next);
  }

  protected onRawInput(event: Event): void {
    if (this.isDisabled()) {
      return;
    }
    const value = (event.target as HTMLInputElement).value;
    this.draftText.set(value);
    const errorMsg = this.validateDraft(value);

    if (errorMsg) {
      this.setValidationMessage(errorMsg);
      return;
    }

    const parsed = this.parseValidDraft(value)!;
    const maxVal = this.max();
    this.localError.set(null);
    this.validationError.emit(null);

    if (this.commitMode() === 'instant') {
      if (parsed !== this.quantity() || (maxVal !== null && parsed > maxVal)) {
        this.quantityChange.emit(parsed);
      }
    }
  }

  protected onInputCommit(): void {
    if (this.isDisabled()) {
      return;
    }
    const errorMsg = this.validateDraft(this.draftText());
    if (errorMsg) {
      this.setValidationMessage(errorMsg);
      return;
    }

    const parsed = this.parseValidDraft(this.draftText())!;
    if (this.commitMode() === 'explicit') {
      const maxVal = this.max();
      if (maxVal !== null && parsed > maxVal) {
        this.setValidationMessage(`Maximum quantity is ${maxVal}.`);
        return;
      }
      this.localError.set(null);
      this.validationError.emit(null);
      if (parsed !== this.quantity()) {
        this.quantityChange.emit(parsed);
      }
    }
  }

  protected onInputBlur(): void {
    if (this.isDisabled()) {
      return;
    }
    const trimmed = this.draftText().trim();
    if (trimmed === '') {
      this.setValidationMessage(`Enter a quantity of at least ${this.min()}.`);
      return;
    }
    if (this.commitMode() === 'explicit') {
      this.onInputCommit();
    }
  }

  private parseValidDraft(raw: string): number | null {
    const trimmed = raw.trim();
    if (!WHOLE_NUMBER_PATTERN.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }

  private validateDraft(raw: string): string | null {
    const trimmed = raw.trim();
    if (trimmed === '') {
      return `Enter a quantity of at least ${this.min()}.`;
    }
    if (!WHOLE_NUMBER_PATTERN.test(trimmed)) {
      return 'Quantity must be a whole number (no decimals or letters).';
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      return 'Entered quantity is too large.';
    }
    if (parsed < this.min()) {
      return `Minimum order quantity is ${this.min()}.`;
    }
    return null;
  }

  private commitValid(next: number): void {
    this.localError.set(null);
    this.draftText.set(String(next));
    this.validationError.emit(null);
    this.quantityChange.emit(next);
  }

  private setValidationMessage(message: string): void {
    this.localError.set(message);
    this.validationError.emit(message);
  }
}
