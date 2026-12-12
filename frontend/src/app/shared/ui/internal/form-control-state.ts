import { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, NgControl, ValidationErrors } from '@angular/forms';

let nextUid = 0;

export function createControlId(prefix: string): string {
  nextUid += 1;
  return `${prefix}-${nextUid}`;
}

/**
 * Subscribes to Angular 22 unified `AbstractControl.events` so zoneless OnPush
 * components react immediately to programmatic touched/status/disabled updates.
 */
export function observeNgControlState(
  ngControl: NgControl | null,
  destroyRef: DestroyRef,
  onChange: () => void,
): void {
  const control = ngControl?.control;
  if (!control) {
    return;
  }
  control.events.pipe(takeUntilDestroyed(destroyRef)).subscribe(() => {
    onChange();
  });
}

export function formatValidationError(errors: ValidationErrors | null | undefined, label?: string): string | null {
  if (!errors) {
    return null;
  }
  const fieldName = label?.trim() || 'This field';

  if (typeof errors['message'] === 'string' && errors['message'].trim() !== '') {
    return errors['message'].trim();
  }
  if (errors['required']) {
    return `${fieldName} is required.`;
  }
  if (errors['email']) {
    return 'Enter a valid email address.';
  }
  if (errors['minlength']) {
    const req = errors['minlength'] as { requiredLength: number };
    return `${fieldName} must be at least ${req.requiredLength} characters.`;
  }
  if (errors['maxlength']) {
    const req = errors['maxlength'] as { requiredLength: number };
    return `${fieldName} must be ${req.requiredLength} characters or fewer.`;
  }
  if (errors['min']) {
    const req = errors['min'] as { min: number };
    return `${fieldName} must be at least ${req.min}.`;
  }
  if (errors['max']) {
    const req = errors['max'] as { max: number };
    return `${fieldName} must be at most ${req.max}.`;
  }
  if (errors['pattern']) {
    return `${fieldName} format is invalid.`;
  }
  return `${fieldName} is invalid.`;
}

export function resolveVisibleControlError(
  explicitError: string | null | undefined,
  control: AbstractControl | null | undefined,
  showWhenDirty: boolean,
  label?: string,
): string | null {
  const manual = explicitError?.trim();
  if (manual) {
    return manual;
  }
  if (!control || !control.invalid) {
    return null;
  }
  if (control.touched || (showWhenDirty && control.dirty)) {
    return formatValidationError(control.errors, label);
  }
  return null;
}
