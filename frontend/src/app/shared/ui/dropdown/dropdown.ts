import { A11yModule, FocusableOption, FocusKeyManager } from '@angular/cdk/a11y';
import { ConnectedPosition, Overlay, OverlayRef } from '@angular/cdk/overlay';
import { CdkPortal, PortalModule } from '@angular/cdk/portal';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Directive,
  ElementRef,
  EmbeddedViewRef,
  inject,
  input,
  OnDestroy,
  output,
  QueryList,
  signal,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { ButtonSize, ButtonVariant } from '../button/button';
import { Icon, IconName } from '../icon/icon';
import { createControlId } from '../internal/form-control-state';
import { OverlayStackService } from '../internal/overlay/overlay-stack.service';

export interface DropdownActionItem<T = unknown> {
  readonly kind?: 'action';
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
  readonly value?: T;
}

export interface DropdownSeparatorItem {
  readonly kind: 'separator';
  readonly id: string;
}

export type DropdownItem<T = unknown> = DropdownActionItem<T> | DropdownSeparatorItem;

@Directive({
  selector: '[appDropdownMenuItem]',
  standalone: true,
})
export class DropdownMenuItemDirective implements FocusableOption {
  private readonly elementRef = inject(ElementRef<HTMLButtonElement>);
  readonly itemDisabled = input<boolean>(false, { alias: 'appDropdownMenuItemDisabled' });

  get disabled(): boolean {
    return this.itemDisabled();
  }

  focus(): void {
    this.elementRef.nativeElement.focus();
  }
}

const MENU_POSITIONS: ConnectedPosition[] = [
  { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
  { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 6 },
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -6 },
  { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -6 },
];

@Component({
  selector: 'app-dropdown',
  standalone: true,
  imports: [PortalModule, A11yModule, Icon, DropdownMenuItemDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dropdown.html',
  styleUrl: './dropdown.scss',
})
export class Dropdown<T = unknown> implements OnDestroy {
  private readonly overlay = inject(Overlay);
  private readonly overlayStack = inject(OverlayStackService);
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('triggerBtn', { read: ElementRef }) private triggerEl?: ElementRef<HTMLButtonElement>;
  @ViewChild(CdkPortal) private portal?: CdkPortal;
  @ViewChildren(DropdownMenuItemDirective) private menuItemDirs?: QueryList<DropdownMenuItemDirective>;

  readonly triggerLabel = input.required<string>();
  readonly triggerIcon = input<IconName | null>(null);
  readonly triggerVariant = input<ButtonVariant>('outline');
  readonly triggerSize = input<ButtonSize>('md');
  readonly showChevron = input<boolean>(true);
  readonly ariaLabel = input<string | null>(null);
  readonly disabled = input<boolean>(false);
  readonly items = input.required<readonly DropdownItem<T>[]>();

  readonly itemSelected = output<DropdownActionItem<T>>();
  readonly openedChange = output<boolean>();

  protected readonly isOpen = signal(false);
  protected readonly menuId = createControlId('brevik-menu');

  private overlayRef: OverlayRef | null = null;
  private keyManager: FocusKeyManager<DropdownMenuItemDirective> | null = null;
  private overlaySubs = new Subscription();

  ngOnDestroy(): void {
    this.disposeOverlay(false);
  }

  protected toggleMenu(): void {
    if (this.disabled()) {
      return;
    }
    if (this.isOpen()) {
      this.closeMenu(true);
    } else {
      this.openMenu('first');
    }
  }

  protected handleTriggerKeydown(event: KeyboardEvent): void {
    if (this.disabled()) {
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!this.isOpen()) {
        this.openMenu('first');
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!this.isOpen()) {
        this.openMenu('last');
      }
    } else if (event.key === 'Escape' && this.isOpen()) {
      event.preventDefault();
      this.closeMenu(true);
    }
  }

  protected handleMenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(true);
      return;
    }

    if (event.key === 'Tab') {
      this.closeMenu(false);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.keyManager?.setNextItemActive();
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.keyManager?.setPreviousItemActive();
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      this.keyManager?.setFirstItemActive();
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      this.keyManager?.setLastItemActive();
      return;
    }

    this.keyManager?.onKeydown(event);
  }

  protected selectAction(item: DropdownActionItem<T>): void {
    if (item.disabled) {
      return;
    }
    this.itemSelected.emit(item);
    this.closeMenu(true);
  }

  private openMenu(focusTarget: 'first' | 'last'): void {
    if (this.isOpen() || !this.portal || !this.triggerEl) {
      return;
    }

    const positionStrategy = this.overlay
      .position()
      .flexibleConnectedTo(this.triggerEl)
      .withPositions(MENU_POSITIONS)
      .withViewportMargin(8)
      .withPush(true);

    this.overlayRef = this.overlay.create({
      hasBackdrop: true,
      backdropClass: ['cdk-overlay-transparent-backdrop', 'brevik-backdrop--clear'],
      panelClass: ['brevik-dropdown-pane'],
      minWidth: Math.max(180, this.triggerEl.nativeElement.getBoundingClientRect().width),
      positionStrategy,
      scrollStrategy: this.overlay.scrollStrategies.reposition(),
      disposeOnNavigation: true,
    });

    const attachedView = this.overlayRef.attach(this.portal) as EmbeddedViewRef<unknown>;
    this.isOpen.set(true);
    this.openedChange.emit(true);
    attachedView.detectChanges?.();
    this.cdr.detectChanges();

    this.overlayStack.register({
      id: this.menuId,
      triggerElement: this.triggerEl.nativeElement,
      close: () => this.closeMenu(false),
    });

    this.overlaySubs = new Subscription();
    this.overlaySubs.add(
      this.overlayRef.backdropClick().subscribe(() => {
        this.closeMenu(false);
      }),
    );

    this.overlaySubs.add(
      this.overlayRef.keydownEvents().subscribe((event) => {
        if (event.key === 'Escape' && this.overlayStack.isTopOverlay(this.menuId)) {
          event.preventDefault();
          event.stopPropagation();
          this.closeMenu(true);
        }
      }),
    );

    this.overlaySubs.add(
      this.overlayRef.detachments().subscribe(() => {
        if (this.isOpen()) {
          this.closeMenu(false);
        }
      }),
    );

    this.keyManager = new FocusKeyManager(this.menuItemDirs!)
      .withWrap(true)
      .skipPredicate((i) => i.disabled);

    queueMicrotask(() => {
      if (!this.isOpen() || !this.keyManager) {
        return;
      }
      if (focusTarget === 'last') {
        this.keyManager.setLastItemActive();
      } else {
        this.keyManager.setFirstItemActive();
      }
    });
  }

  private closeMenu(restoreFocus: boolean): void {
    if (!this.isOpen()) {
      return;
    }
    this.disposeOverlay(restoreFocus);
    this.openedChange.emit(false);
  }

  private disposeOverlay(restoreFocus: boolean): void {
    this.isOpen.set(false);
    this.overlayStack.unregister(this.menuId);
    this.overlaySubs.unsubscribe();
    this.keyManager?.destroy();
    this.keyManager = null;

    if (this.overlayRef) {
      this.overlayRef.dispose();
      this.overlayRef = null;
    }

    if (restoreFocus && this.triggerEl) {
      queueMicrotask(() => {
        this.overlayStack.restoreFocus(this.triggerEl?.nativeElement ?? null);
      });
    }
  }
}
