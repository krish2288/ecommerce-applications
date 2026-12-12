import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Input, InputType } from './input';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, Input],
  template: `
    <app-input
      [formControl]="control"
      label="Email Address"
      [type]="type()"
      hint="We send receipts here."
      [required]="true"
    />
  `,
})
class InputHostComponent {
  readonly control = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.email],
  });
  readonly type = signal<InputType>('email');
}

describe('Input', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [InputHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('propagates CVA values, blocks premature errors, and reveals accessible validation on blur', async () => {
    const fixture = TestBed.createComponent(InputHostComponent);
    await fixture.whenStable();

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const labelEl = fixture.nativeElement.querySelector('label') as HTMLLabelElement;

    expect(labelEl.getAttribute('for')).toBe(inputEl.id);
    expect(inputEl.getAttribute('aria-invalid')).toBe('false');
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();

    inputEl.value = 'invalid-email';
    inputEl.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(fixture.componentInstance.control.value).toBe('invalid-email');
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();

    inputEl.dispatchEvent(new Event('blur'));
    await fixture.whenStable();

    const errorEl = fixture.nativeElement.querySelector('[role="alert"]') as HTMLElement;
    expect(errorEl).not.toBeNull();
    expect(inputEl.getAttribute('aria-invalid')).toBe('true');
    expect(inputEl.getAttribute('aria-describedby')).toContain(errorEl.id);

    fixture.componentInstance.control.disable();
    await fixture.whenStable();
    expect(inputEl.disabled).toBe(true);
  });

  it('supports password visibility toggle cleanly without disabling control access', async () => {
    const fixture = TestBed.createComponent(InputHostComponent);
    fixture.componentInstance.type.set('password');
    await fixture.whenStable();

    const inputEl = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const toggleBtn = fixture.nativeElement.querySelector('button.ui-input__toggle') as HTMLButtonElement;

    expect(inputEl.type).toBe('password');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    toggleBtn.click();
    await fixture.whenStable();
    expect(inputEl.type).toBe('text');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(toggleBtn.getAttribute('aria-label')).toBe('Hide password');
  });
});
