import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Radio, RadioOption } from './radio';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, Radio],
  template: `
    <app-radio
      [formControl]="control"
      [options]="options"
      label="Payment Method"
      orientation="horizontal"
    />
  `,
})
class RadioHostComponent {
  readonly options: readonly RadioOption<'CREDIT_CARD' | 'UPI' | 'NET_BANKING'>[] = [
    { label: 'Credit Card', value: 'CREDIT_CARD', description: 'Simulated card authorization' },
    { label: 'UPI', value: 'UPI' },
    { label: 'Net Banking', value: 'NET_BANKING', disabled: true },
  ];
  readonly control = new FormControl<'CREDIT_CARD' | 'UPI' | 'NET_BANKING'>('CREDIT_CARD', {
    nonNullable: true,
  });
}

describe('Radio', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RadioHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('uses fieldset radiogroup semantics, disables disabled options, and updates FormControl', async () => {
    const fixture = TestBed.createComponent(RadioHostComponent);
    await fixture.whenStable();

    const group = fixture.nativeElement.querySelector('fieldset[role="radiogroup"]') as HTMLFieldSetElement;
    const radios = Array.from(group.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];

    expect(group.querySelector('legend')?.textContent).toContain('Payment Method');
    expect(radios[0].checked).toBe(true);
    expect(radios[2].disabled).toBe(true);

    radios[1].click();
    await fixture.whenStable();
    expect(fixture.componentInstance.control.value).toBe('UPI');
    expect(radios[1].checked).toBe(true);
  });
});
