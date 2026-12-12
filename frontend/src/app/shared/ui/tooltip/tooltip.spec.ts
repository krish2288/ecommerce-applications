import { OverlayContainer } from '@angular/cdk/overlay';
import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TooltipDirective } from './tooltip.directive';

@Component({
  standalone: true,
  imports: [TooltipDirective],
  template: `
    <button
      type="button"
      id="tip-trigger"
      [appTooltip]="tip()"
      tooltipPlacement="bottom"
      [tooltipDelay]="100"
      [tooltipHideDelay]="0"
      [tooltipDisabled]="disabled()"
    >
      Stock Help
    </button>
  `,
})
class TooltipHostComponent {
  readonly tip = signal('Verified live inventory count.');
  readonly disabled = signal(false);
}

describe('TooltipDirective', () => {
  let overlayContainer: OverlayContainer;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TooltipHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    overlayContainer = TestBed.inject(OverlayContainer);
  });

  afterEach(() => {
    vi.useRealTimers();
    overlayContainer.ngOnDestroy();
  });

  it('associates aria-describedby, shows on focus/hover delay, dismisses on Escape, and cleans on destroy', async () => {
    const fixture = TestBed.createComponent(TooltipHostComponent);
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('#tip-trigger') as HTMLButtonElement;
    const describedById = trigger.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();

    vi.useFakeTimers();
    trigger.dispatchEvent(new FocusEvent('focus'));
    vi.advanceTimersByTime(100);
    await fixture.whenStable();

    const container = overlayContainer.getContainerElement();
    expect(container.querySelector('.ui-tooltip')?.textContent?.trim()).toBe(
      'Verified live inventory count.',
    );

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(container.querySelector('.ui-tooltip')).toBeNull();

    trigger.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(100);
    expect(container.querySelector('.ui-tooltip')).not.toBeNull();

    fixture.destroy();
    expect(overlayContainer.getContainerElement().querySelector('.ui-tooltip')).toBeNull();
  });

  it('suppresses tooltip overlay and accessible description when disabled', async () => {
    const fixture = TestBed.createComponent(TooltipHostComponent);
    fixture.componentInstance.disabled.set(true);
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('#tip-trigger') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-describedby')).toBeNull();

    vi.useFakeTimers();
    trigger.dispatchEvent(new FocusEvent('focus'));
    vi.advanceTimersByTime(300);
    expect(overlayContainer.getContainerElement().querySelector('.ui-tooltip')).toBeNull();
  });
});
