import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { vi } from 'vitest';
import { QuantitySelector } from './quantity-selector';

describe('QuantitySelector', () => {
  it('increments and decrements within configured bounds and disables at min/max', async () => {
    TestBed.configureTestingModule({
      imports: [QuantitySelector],
      providers: [provideZonelessChangeDetection()],
    });

    const fixture = TestBed.createComponent(QuantitySelector);
    fixture.componentRef.setInput('quantity', 1);
    fixture.componentRef.setInput('min', 1);
    fixture.componentRef.setInput('max', 3);

    const emitted: number[] = [];
    fixture.componentInstance.quantityChange.subscribe((val) => {
      emitted.push(val);
      fixture.componentRef.setInput('quantity', val);
    });

    await fixture.whenStable();

    const decBtn = fixture.debugElement.query(By.css('button[aria-label="Decrease quantity"]'))
      .nativeElement as HTMLButtonElement;
    const incBtn = fixture.debugElement.query(By.css('button[aria-label="Increase quantity"]'))
      .nativeElement as HTMLButtonElement;

    expect(decBtn.disabled).toBe(true);
    expect(incBtn.disabled).toBe(false);

    incBtn.click();
    await fixture.whenStable();
    expect(emitted).toEqual([2]);

    incBtn.click();
    await fixture.whenStable();
    expect(emitted).toEqual([2, 3]);
    expect(incBtn.disabled).toBe(true);

    decBtn.click();
    await fixture.whenStable();
    expect(emitted).toEqual([2, 3, 2]);
  });

  it('rejects non-integer, zero, and blank manual input with explicit error messages', async () => {
    TestBed.configureTestingModule({
      imports: [QuantitySelector],
      providers: [provideZonelessChangeDetection()],
    });

    const fixture = TestBed.createComponent(QuantitySelector);
    fixture.componentRef.setInput('quantity', 1);
    fixture.componentRef.setInput('max', 10);

    const qtySpy = vi.fn();
    const errSpy = vi.fn();
    fixture.componentInstance.quantityChange.subscribe(qtySpy);
    fixture.componentInstance.validationError.subscribe(errSpy);

    await fixture.whenStable();

    const inputEl = fixture.debugElement.query(By.css('input')).nativeElement as HTMLInputElement;

    inputEl.value = '1.5';
    inputEl.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(qtySpy).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')?.textContent,
    ).toContain('whole number');

    inputEl.value = '0';
    inputEl.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(qtySpy).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')?.textContent,
    ).toContain('Minimum order quantity');

    inputEl.value = '';
    inputEl.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(qtySpy).not.toHaveBeenCalled();

    inputEl.value = '4';
    inputEl.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(qtySpy).toHaveBeenCalledWith(4);
    expect(errSpy).toHaveBeenLastCalledWith(null);
  });

  it('disables all interactive controls when disabled is true', async () => {
    TestBed.configureTestingModule({
      imports: [QuantitySelector],
      providers: [provideZonelessChangeDetection()],
    });

    const fixture = TestBed.createComponent(QuantitySelector);
    fixture.componentRef.setInput('disabled', true);
    await fixture.whenStable();

    const decBtn = fixture.debugElement.query(By.css('button[aria-label="Decrease quantity"]'))
      .nativeElement as HTMLButtonElement;
    const incBtn = fixture.debugElement.query(By.css('button[aria-label="Increase quantity"]'))
      .nativeElement as HTMLButtonElement;
    const inputEl = fixture.debugElement.query(By.css('input')).nativeElement as HTMLInputElement;

    expect(decBtn.disabled).toBe(true);
    expect(incBtn.disabled).toBe(true);
    expect(inputEl.disabled).toBe(true);
  });

  it('holds manual edits in explicit mode until Enter or Update click without committing intermediate keystrokes', async () => {
    TestBed.configureTestingModule({
      imports: [QuantitySelector],
      providers: [provideZonelessChangeDetection()],
    });

    const fixture = TestBed.createComponent(QuantitySelector);
    fixture.componentRef.setInput('quantity', 2);
    fixture.componentRef.setInput('max', 20);
    fixture.componentRef.setInput('commitMode', 'explicit');

    const qtySpy = vi.fn();
    fixture.componentInstance.quantityChange.subscribe(qtySpy);
    await fixture.whenStable();

    const inputEl = fixture.debugElement.query(By.css('input')).nativeElement as HTMLInputElement;
    inputEl.value = '5';
    inputEl.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(qtySpy).not.toHaveBeenCalled();

    const updateBtn = (fixture.nativeElement as HTMLElement).querySelector(
      '.qty-selector__apply',
    ) as HTMLButtonElement;
    expect(updateBtn).toBeTruthy();

    updateBtn.click();
    await fixture.whenStable();
    expect(qtySpy).toHaveBeenCalledWith(5);
  });
});
