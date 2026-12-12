import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Select, SelectOption } from './select';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, Select],
  template: `
    <app-select
      [formControl]="control"
      [options]="options"
      label="Category"
      placeholder="Choose a category"
      [required]="true"
    />
  `,
})
class SelectHostComponent {
  readonly options: readonly SelectOption<number>[] = [
    { label: 'Electronics', value: 1 },
    { label: 'Clothing', value: 2 },
    { label: 'Books', value: 4, disabled: true },
  ];
  readonly control = new FormControl<number | null>(null, [Validators.required]);
}

describe('Select', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SelectHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('preserves typed numeric values across native option selection and handles validation on blur', async () => {
    const fixture = TestBed.createComponent(SelectHostComponent);
    await fixture.whenStable();

    const selectEl = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    selectEl.value = '2';
    selectEl.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(fixture.componentInstance.control.value).toBe(2);
    expect(typeof fixture.componentInstance.control.value).toBe('number');

    fixture.componentInstance.control.setValue(null);
    selectEl.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
  });
});
