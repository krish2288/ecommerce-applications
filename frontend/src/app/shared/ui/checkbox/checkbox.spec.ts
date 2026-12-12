import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Checkbox } from './checkbox';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, Checkbox],
  template: `
    <app-checkbox
      [formControl]="control"
      label="Accept terms"
      [indeterminate]="indeterminate()"
      [required]="true"
    />
  `,
})
class CheckboxHostComponent {
  readonly control = new FormControl(false, { nonNullable: true, validators: [Validators.requiredTrue] });
  readonly indeterminate = signal(false);
}

describe('Checkbox', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CheckboxHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('supports indeterminate state, CVA checked propagation, and touched validation', async () => {
    const fixture = TestBed.createComponent(CheckboxHostComponent);
    await fixture.whenStable();

    const cb = fixture.nativeElement.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(cb.checked).toBe(false);

    fixture.componentInstance.indeterminate.set(true);
    await fixture.whenStable();
    expect(cb.indeterminate).toBe(true);

    fixture.componentInstance.indeterminate.set(false);
    cb.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.control.value).toBe(true);

    cb.click();
    cb.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
  });
});
