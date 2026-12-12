import { A11yModule } from '@angular/cdk/a11y';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { CdkPortal, PortalModule } from '@angular/cdk/portal';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  ViewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Icon } from '../icon/icon';
import { createControlId } from '../internal/form-control-state';
import { OverlayScrollLockService } from '../internal/overlay/overlay-scroll-lock.service';
import { OverlayStackService } from '../internal/overlay/overlay-stack.service';

export type DrawerPlacement = 'left' | 'right';
export type DrawerCloseReason = 'backdrop' | 'escape' | 'button' | 'programmatic';

@Component({
  selector: 'app-drawer',
  standalone: true,
  imports: [PortalModule, A11yModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './drawer.html',
  styleUrl: './drawer.scss',
})
export class Drawer implements OnDestroy {
  private readonly overlay = inject(Overlay);
  private readonly destroyRef = inject(DestroyRef);
  private readonly scrollLock = inject(OverlayScrollLockService);
  private readonly overlayStack = inject(OverlayStackService);

  @ViewChild(CdkPortal) private portal?: CdkPortal;

  readonly open = input<boolean>(false);
  readonly placement = input<DrawerPlacement>('right');
  readonly desktopWidth = input<string>('420px');
  readonly title = input.required<string>();
  readonly description = input<string | null>(null);
  readonly showCloseButton = input<boolean>(true);
  readonly closeOnBackdrop = input<boolean>(true);
  readonly closeOnEscape = input<boolean>(true);
  readonly closeLabel = input<string>('Close panel');

  readonly openChange = output<boolean>();
  readonly closed = output<DrawerCloseReason>();

  protected readonly drawerId = createControlId('brevik-drawer');
  protected readonly titleId = `${this.drawerId}-title`;
  protected readonly descId = `${this.drawerId}-desc`;
  protected readonly isRendered = signal(false);

  private overlayRef: OverlayRef | null = null;
  private triggerElement: HTMLElement | null = null;

  protected readonly resolvedPanelWidth = computed(
    () => `min(92vw, ${this.desktopWidth().trim() || '420px'})`,
  );

  constructor() {
    effect(() => {
      const shouldBeOpen = this.open();
      if (shouldBeOpen) {
        queueMicrotask(() => {
          if (this.open() && !this.isRendered()) {
            this.attachOverlay();
          }
        });
      } else if (this.isRendered()) {
        this.detachOverlay('programmatic', false);
      }
    });
  }

  ngOnDestroy(): void {
    this.disposeOverlay();
  }

  protected requestClose(reason: DrawerCloseReason): void {
    if (!this.isRendered()) {
      return;
    }
    this.detachOverlay(reason, true);
  }

  private attachOverlay(): void {
    if (this.isRendered() || !this.portal) {
      return;
    }

    this.triggerElement = this.overlayStack.captureActiveElement();
    const isLeft = this.placement() === 'left';
    const positionStrategy = isLeft
      ? this.overlay.position().global().left('0').top('0')
      : this.overlay.position().global().right('0').top('0');

    this.overlayRef = this.overlay.create({
      hasBackdrop: true,
      backdropClass: ['brevik-backdrop'],
      panelClass: ['brevik-drawer-pane', `brevik-drawer-pane--${this.placement()}`],
      height: '100%',
      positionStrategy,
      scrollStrategy: this.overlay.scrollStrategies.noop(),
      disposeOnNavigation: true,
    });

    this.overlayRef.attach(this.portal);
    this.isRendered.set(true);
    this.scrollLock.acquire(this.drawerId);

    this.overlayStack.register({
      id: this.drawerId,
      triggerElement: this.triggerElement,
      close: () => this.requestClose('programmatic'),
    });

    this.overlayRef
      .backdropClick()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (this.closeOnBackdrop() && this.overlayStack.isTopOverlay(this.drawerId)) {
          this.requestClose('backdrop');
        }
      });

    this.overlayRef
      .keydownEvents()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((event) => {
        if (
          event.key === 'Escape' &&
          this.closeOnEscape() &&
          this.overlayStack.isTopOverlay(this.drawerId)
        ) {
          event.preventDefault();
          event.stopPropagation();
          this.requestClose('escape');
        }
      });
  }

  private detachOverlay(reason: DrawerCloseReason, emitOpenChange: boolean): void {
    if (!this.isRendered()) {
      return;
    }
    const triggerToRestore = this.triggerElement;
    this.disposeOverlay();

    if (emitOpenChange) {
      this.openChange.emit(false);
    }
    this.closed.emit(reason);

    queueMicrotask(() => {
      this.overlayStack.restoreFocus(triggerToRestore);
    });
  }

  private disposeOverlay(): void {
    this.isRendered.set(false);
    this.overlayStack.unregister(this.drawerId);
    this.scrollLock.release(this.drawerId);
    if (this.overlayRef) {
      this.overlayRef.dispose();
      this.overlayRef = null;
    }
  }
}
