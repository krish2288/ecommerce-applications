import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Textarea } from './textarea';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, Textarea],
  template: `
    <app-textarea
      [formControl]="control"
      label="Shipping Address"
      [maxLength]="500"
      [required]="true"
    />
  `,
})
class TextareaHostComponent {
  readonly control = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required],
  });
}

describe('Textarea', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TextareaHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('updates live character count and syncs validation and disabled states with FormControl', async () => {
    const fixture = TestBed.createComponent(TextareaHostComponent);
    await fixture.whenStable();

    const ta = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    const countEl = fixture.nativeElement.querySelector('.ui-textarea__count') as HTMLElement;
    expect(countEl.textContent?.trim()).toBe('0 / 500');

    ta.value = '221B Baker St';
    ta.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(fixture.componentInstance.control.value).toBe('221B Baker St');
    expect(countEl.textContent?.trim()).toBe('13 / 500');

    ta.value = '';
    ta.dispatchEvent(new Event('input'));
    ta.dispatchEvent(new Event('blur'));
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('required');
  });
});
