import { AbstractControl, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';

/**
 * Requires a non-whitespace value, matching Spring `@NotBlank`.
 */
export function trimmedRequiredValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = typeof control.value === 'string' ? control.value : '';
    return raw.trim().length > 0 ? null : { required: true };
  };
}

/**
 * Validates email format after trimming leading/trailing whitespace.
 */
export function trimmedEmailValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = typeof control.value === 'string' ? control.value : '';
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    return Validators.email({ ...control, value: trimmed } as AbstractControl);
  };
}

/**
 * Requires trimmed non-empty string length within `[min, max]`, aligning with
 * Spring `@NotBlank` + `@Size(min, max)` backend DTO validation.
 */
export function trimmedLengthValidator(min: number, max: number, label: string): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = typeof control.value === 'string' ? control.value : '';
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (trimmed.length < min || trimmed.length > max) {
      return {
        message: `${label} must be ${min} to ${max} characters.`,
      };
    }
    return null;
  };
}

/**
 * Validates optional phone numbers (`10–20` trimmed characters when provided)
 * matching `UserDTO.RegisterRequest` and `UserDTO.UpdateRequest`.
 */
export function optionalPhoneValidator(allowBlank = true): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = typeof control.value === 'string' ? control.value : '';
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return allowBlank
        ? null
        : { message: 'Enter 10 to 20 characters to update your phone number.' };
    }
    if (trimmed.length < 10 || trimmed.length > 20) {
      return {
        message: 'Phone number must be 10 to 20 characters.',
      };
    }
    return null;
  };
}

/**
 * Cross-field validator ensuring `password` and `confirmPassword` controls match.
 */
export function passwordMatchValidator(group: AbstractControl): ValidationErrors | null {
  const password = group.get('password')?.value;
  const confirm = group.get('confirmPassword')?.value;
  if (typeof confirm !== 'string' || confirm.length === 0) {
    return null;
  }
  return password === confirm ? null : { passwordMismatch: true };
}
