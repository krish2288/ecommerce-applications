import { CdkTrapFocus } from '@angular/cdk/a11y';
import { DatePipe } from '@angular/common';
import { ConnectedPosition, Overlay, OverlayRef } from '@angular/cdk/overlay';
import { CdkPortal, PortalModule } from '@angular/cdk/portal';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  OnDestroy,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { AuthStore } from '../../../../core/auth/auth.store';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { createControlId } from '../../../../shared/ui/internal/form-control-state';
import { OverlayStackService } from '../../../../shared/ui/internal/overlay/overlay-stack.service';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { NotificationIndicatorStore } from '../../data/notification-indicator.store';
import { NotificationDto } from '../../data/notification.model';
import {
  describeNotificationCategory,
  describeNotificationChannel,
  resolveNotificationActions,
} from '../../data/notification.utils';

const BELL_PANEL_POSITIONS: ConnectedPosition[] = [
  { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 8 },
  { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 8 },
  { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -8 },
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -8 },
];

@Component({
  selector: 'app-notification-bell-menu',
  standalone: true,
  imports: [CdkTrapFocus, DatePipe, RouterLink, PortalModule, Badge, Button, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './notification-bell-menu.html',
  styleUrl: './notification-bell-menu.scss',
})
export class NotificationBellMenu implements OnDestroy {
  private readonly authStore = inject(AuthStore);
  private readonly overlay = inject(Overlay);
  private readonly overlayStack = inject(OverlayStackService);
  protected readonly notificationStore = inject(NotificationIndicatorStore);

  @ViewChild('bellTriggerBtn', { read: ElementRef })
  private triggerEl?: ElementRef<HTMLButtonElement>;

  @ViewChild(CdkPortal) private portal?: CdkPortal;

  protected readonly isOpen = signal(false);
  protected readonly panelId = createControlId('brevik-bell-panel');
  protected readonly headingId = createControlId('brevik-bell-heading');

  private overlayRef: OverlayRef | null = null;
  private overlaySubs = new Subscription();

  protected readonly unreadBadgeText = computed(() => {
    if (this.notificationStore.unreadCountState() !== 'authoritative') {
      return null;
    }
    const count = this.notificationStore.unreadCount();
    if (count === null || count <= 0) {
      return null;
    }
    return count > 99 ? '99+' : String(count);
  });

  protected readonly showStatusDot = computed(() => {
    const state = this.notificationStore.unreadCountState();
    return state === 'unavailable' || state === 'stale';
  });

  protected readonly canMarkAllRead = computed(
    () =>
      this.notificationStore.hasUnread() ||
      this.notificationStore.recentNotifications().some((item) => !item.readStatus),
  );

  protected readonly notificationAriaLabel = computed(() => {
    const state = this.notificationStore.unreadCountState();
    if (state === 'unavailable') {
      return 'Notifications, unread count unavailable';
    }
    if (state === 'stale') {
      return 'Notifications, unread count may be out of date';
    }
    const count = this.notificationStore.unreadCount();
    if (state !== 'authoritative' || count === null) {
      return 'Notifications';
    }
    return count === 1 ? 'Notifications, 1 unread' : `Notifications, ${count} unread`;
  });

  constructor() {
    // Immediately close and clear panel if session ends or user switches while menu is open.
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const epoch = this.authStore.sessionEpoch();
      untracked(() => {
        void epoch;
        if (!authenticated && this.isOpen()) {
          this.closePanel(false);
        }
      });
    });
  }

  ngOnDestroy(): void {
    this.disposeOverlay();
  }

  protected togglePanel(): void {
    if (!this.authStore.isAuthenticated()) {
      this.closePanel(false);
      return;
    }
    if (this.isOpen()) {
      this.closePanel(false);
      return;
    }
    this.openPanel();
  }

  protected openPanel(): void {
    if (this.isOpen() || !this.triggerEl || !this.portal) {
      return;
    }

    this.notificationStore.loadRecentForDropdown();

    const positionStrategy = this.overlay
      .position()
      .flexibleConnectedTo(this.triggerEl)
      .withPositions(BELL_PANEL_POSITIONS)
      .withViewportMargin(12)
      .withFlexibleDimensions(true)
      .withPush(true);

    this.overlayRef = this.overlay.create({
      positionStrategy,
      maxHeight: 'min(520px, calc(100dvh - 24px))',
      hasBackdrop: true,
      backdropClass: 'cdk-overlay-transparent-backdrop',
      scrollStrategy: this.overlay.scrollStrategies.reposition(),
    });

    this.overlaySubs = new Subscription();
    this.overlaySubs.add(
      this.overlayRef.backdropClick().subscribe(() => {
        this.closePanel(false);
      }),
    );
    this.overlaySubs.add(
      this.overlayRef.keydownEvents().subscribe((event) => {
        if (event.key === 'Escape' && this.overlayStack.isTopOverlay(this.panelId)) {
          event.preventDefault();
          event.stopPropagation();
          this.closePanel(true);
        }
      }),
    );

    this.overlayRef.attach(this.portal);
    this.isOpen.set(true);
    queueMicrotask(() => {
      if (this.isOpen()) {
        const panel = this.overlayRef?.overlayElement.querySelector<HTMLElement>('.bell-panel');
        panel?.focus({ preventScroll: true });
      }
    });

    this.overlayStack.register({
      id: this.panelId,
      triggerElement: this.triggerEl.nativeElement,
      close: () => this.closePanel(false),
    });
  }

  protected closePanel(restoreFocus: boolean): void {
    if (!this.isOpen() && !this.overlayRef) {
      return;
    }
    this.disposeOverlay();
    this.isOpen.set(false);
    if (restoreFocus && this.triggerEl?.nativeElement.isConnected) {
      queueMicrotask(() => this.triggerEl?.nativeElement.focus());
    }
  }

  protected retryRecent(): void {
    this.notificationStore.loadRecentForDropdown(true);
  }

  protected onMarkOneRead(item: NotificationDto, event: Event): void {
    event.stopPropagation();
    this.notificationStore.markOneRead(item.id);
  }

  protected onMarkAllRead(): void {
    this.notificationStore.markAllRead();
  }

  protected categoryMeta(item: NotificationDto) {
    return describeNotificationCategory(item.type);
  }

  protected channelMeta(item: NotificationDto) {
    return describeNotificationChannel(item);
  }

  protected primaryAction(item: NotificationDto) {
    return resolveNotificationActions(item)[0] ?? null;
  }

  protected isMarkingId(id: number): boolean {
    return this.notificationStore.pendingReadIds().has(id);
  }

  private disposeOverlay(): void {
    this.overlayStack.unregister(this.panelId);
    this.overlaySubs.unsubscribe();
    this.overlaySubs = new Subscription();
    if (this.overlayRef) {
      this.overlayRef.dispose();
      this.overlayRef = null;
    }
  }
}
