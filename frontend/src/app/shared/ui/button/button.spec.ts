import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Button, ButtonSize, ButtonVariant, NativeButtonType } from './button';

@Component({
  standalone: true,
  imports: [Button],
  template: `
    <app-button
      [type]="type()"
      [variant]="variant()"
      [size]="size()"
      [fullWidth]="fullWidth()"
      [disabled]="disabled()"
      [loading]="loading()"
      leadingIcon="cart"
      (pressed)="clickCount = clickCount + 1"
    >
      Add to Bag
    </app-button>
  `,
})
class ButtonHostComponent {
  readonly type = signal<NativeButtonType>('button');
  readonly variant = signal<ButtonVariant>('primary');
  readonly size = signal<ButtonSize>('md');
  readonly fullWidth = signal(false);
  readonly disabled = signal(false);
  readonly loading = signal(false);
  clickCount = 0;
}

describe('Button', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ButtonHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('defaults safely to type=button, renders variant/size classes, and emits pressed when enabled', async () => {
    const fixture = TestBed.createComponent(ButtonHostComponent);
    await fixture.whenStable();

    const btn = fixture.nativeElement.querySelector('button.ui-btn') as HTMLButtonElement;
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.classList).toContain('ui-btn--primary');
    expect(btn.classList).toContain('ui-btn--md');

    btn.click();
    expect(fixture.componentInstance.clickCount).toBe(1);

    fixture.componentInstance.type.set('submit');
    fixture.componentInstance.variant.set('danger');
    fixture.componentInstance.fullWidth.set(true);
    await fixture.whenStable();

    expect(btn.getAttribute('type')).toBe('submit');
    expect(btn.classList).toContain('ui-btn--danger');
    expect(btn.classList).toContain('ui-btn--full');
  });

  it('prevents repeated activation while loading and keeps stable hidden label dimensions', async () => {
    const fixture = TestBed.createComponent(ButtonHostComponent);
    const host = fixture.componentInstance;
    host.loading.set(true);
    await fixture.whenStable();

    const btn = fixture.nativeElement.querySelector('button.ui-btn') as HTMLButtonElement;
    const content = fixture.nativeElement.querySelector('.ui-btn__content') as HTMLElement;

    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(content.classList).toContain('ui-btn__content--hidden');
    expect(btn.querySelector('app-spinner')).not.toBeNull();

    btn.click();
    btn.click();
    expect(host.clickCount).toBe(0);

    host.loading.set(false);
    host.disabled.set(true);
    await fixture.whenStable();

    expect(btn.disabled).toBe(true);
    btn.click();
    expect(host.clickCount).toBe(0);
  });
});
