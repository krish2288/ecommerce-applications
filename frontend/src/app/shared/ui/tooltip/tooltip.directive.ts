import { AriaDescriber } from '@angular/cdk/a11y';
import { ConnectedPosition, Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import {
  Directive,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
} from '@angular/core';
import { fromEvent, Subscription } from 'rxjs';
import { TooltipPanel } from './tooltip-panel';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

const POSITION_MAP: Readonly<Record<TooltipPlacement, ConnectedPosition[]>> = {
  top: [
    { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -8 },
    { originX: 'center', originY: 'bottom', overlayX: 'center', overlayY: 'top', offsetY: 8 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -8 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  ],
  bottom: [
    { originX: 'center', originY: 'bottom', overlayX: 'center', overlayY: 'top', offsetY: 8 },
    { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -8 },
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 8 },
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
  ],
  left: [
    { originX: 'start', originY: 'center', overlayX: 'end', overlayY: 'center', offsetX: -8 },
    { originX: 'end', originY: 'center', overlayX: 'start', overlayY: 'center', offsetX: 8 },
    { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -8 },
  ],
  right: [
    { originX: 'end', originY: 'center', overlayX: 'start', overlayY: 'center', offsetX: 8 },
    { originX: 'start', originY: 'center', overlayX: 'end', overlayY: 'center', offsetX: -8 },
    { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -8 },
  ],
};

@Directive({
  selector: '[appTooltip]',
  standalone: true,
  host: {
    '(mouseenter)': 'onPointerEnter()',
    '(mouseleave)': 'onPointerLeave()',
    '(focus)': 'onFocusIn()',
    '(blur)': 'onFocusOut()',
  },
})
export class TooltipDirective implements OnDestroy {
  private readonly hostRef = inject(ElementRef<HTMLElement>);
  private readonly overlay = inject(Overlay);
  private readonly ariaDescriber = inject(AriaDescriber);
  private readonly document = inject(DOCUMENT);

  readonly text = input.required<string>({ alias: 'appTooltip' });
  readonly placement = input<TooltipPlacement>('top', { alias: 'tooltipPlacement' });
  readonly showDelay = input<number>(200, { alias: 'tooltipDelay' });
  readonly hideDelay = input<number>(80, { alias: 'tooltipHideDelay' });
  readonly disabled = input<boolean>(false, { alias: 'tooltipDisabled' });

  private overlayRef: OverlayRef | null = null;
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private escapeSub: Subscription | null = null;
  private lastDescribedText: string | null = null;

  constructor() {
    effect(() => {
      const msg = this.disabled() ? '' : this.text().trim();
      const el = this.hostRef.nativeElement;

      if (this.lastDescribedText && this.lastDescribedText !== msg) {
        this.ariaDescriber.removeDescription(el, this.lastDescribedText);
        this.lastDescribedText = null;
      }

      if (msg && this.lastDescribedText !== msg) {
        this.ariaDescriber.describe(el, msg);
        this.lastDescribedText = msg;
      }

      if (!msg) {
        this.hideImmediately();
      }
    });
  }

  ngOnDestroy(): void {
    this.clearTimers();
    this.hideImmediately();
    if (this.lastDescribedText) {
      this.ariaDescriber.removeDescription(this.hostRef.nativeElement, this.lastDescribedText);
      this.lastDescribedText = null;
    }
  }

  protected onPointerEnter(): void {
    this.scheduleShow();
  }

  protected onPointerLeave(): void {
    this.scheduleHide();
  }

  protected onFocusIn(): void {
    this.scheduleShow();
  }

  protected onFocusOut(): void {
    this.hideImmediately();
  }

  private scheduleShow(): void {
    const msg = this.text().trim();
    if (this.disabled() || !msg) {
      return;
    }
    this.clearTimers();
    const delay = Math.max(0, this.showDelay());
    if (delay === 0) {
      this.showNow();
      return;
    }
    this.showTimer = setTimeout(() => {
      this.showTimer = null;
      this.showNow();
    }, delay);
  }

  private scheduleHide(): void {
    if (this.showTimer) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    if (!this.overlayRef?.hasAttached()) {
      return;
    }
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
    }
    const delay = Math.max(0, this.hideDelay());
    if (delay === 0) {
      this.hideImmediately();
      return;
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.hideImmediately();
    }, delay);
  }

  private showNow(): void {
    const msg = this.text().trim();
    if (this.disabled() || !msg) {
      return;
    }

    if (!this.overlayRef) {
      const positionStrategy = this.overlay
        .position()
        .flexibleConnectedTo(this.hostRef)
        .withPositions(POSITION_MAP[this.placement()])
        .withViewportMargin(8)
        .withPush(true);

      this.overlayRef = this.overlay.create({
        hasBackdrop: false,
        panelClass: ['brevik-tooltip-pane'],
        positionStrategy,
        scrollStrategy: this.overlay.scrollStrategies.reposition(),
        disposeOnNavigation: true,
      });
    }

    if (!this.overlayRef.hasAttached()) {
      const ref = this.overlayRef.attach(new ComponentPortal(TooltipPanel));
      ref.instance.message.set(msg);

      this.escapeSub = fromEvent<KeyboardEvent>(this.document, 'keydown').subscribe((event) => {
        if (event.key === 'Escape') {
          this.hideImmediately();
        }
      });
      this.escapeSub.add(
        this.overlayRef.detachments().subscribe(() => {
          this.hideImmediately();
        }),
      );
    }
  }

  private hideImmediately(): void {
    this.clearTimers();
    this.escapeSub?.unsubscribe();
    this.escapeSub = null;
    if (this.overlayRef) {
      this.overlayRef.dispose();
      this.overlayRef = null;
    }
  }

  private clearTimers(): void {
    if (this.showTimer) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
}
