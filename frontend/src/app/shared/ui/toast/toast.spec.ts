import { LiveAnnouncer } from '@angular/cdk/a11y';
import { OverlayContainer } from '@angular/cdk/overlay';
import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConfirmDialogService } from '../confirm-dialog/confirm-dialog.service';
import { DialogLayout } from '../dialog/dialog-container';
import { DialogService } from '../dialog/dialog.service';
import { Drawer } from '../drawer/drawer';
import { OverlayScrollLockService } from '../internal/overlay/overlay-scroll-lock.service';
import { ToastContainer } from './toast-container';
import { ToastService } from './toast.service';

@Component({
  standalone: true,
  imports: [DialogLayout],
  template: `
    <app-dialog title="Modal Dialog">
      <p>Modal content</p>
      <div dialog-actions><button type="button">OK</button></div>
    </app-dialog>
  `,
})
class ModalProbeComponent {}

@Component({
  standalone: true,
  imports: [Drawer, ToastContainer],
  template: `
    <button type="button" id="outer-trigger">Trigger</button>
    <app-drawer [(open)]="drawerOpen" title="Nested Drawer">
      <p>Drawer body</p>
    </app-drawer>
    <app-toast-container />
  `,
})
class ToastModalHostComponent {
  readonly drawerOpen = signal(false);
}

describe('ToastService & ToastContainer', () => {
  let service: ToastService;
  let liveAnnouncer: LiveAnnouncer;
  let overlayContainer: OverlayContainer;
  let scrollLock: OverlayScrollLockService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ToastContainer, ToastModalHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    service = TestBed.inject(ToastService);
    liveAnnouncer = TestBed.inject(LiveAnnouncer);
    overlayContainer = TestBed.inject(OverlayContainer);
    scrollLock = TestBed.inject(OverlayScrollLockService);
    service.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    service.clear();
    scrollLock.releaseAll();
    overlayContainer.ngOnDestroy();
    document.querySelectorAll('.cdk-live-announcer-element').forEach((el) => el.remove());
  });

  it('bounds stack to 3 items, deduplicates toasts, escapes HTML, and announces once via CDK LiveAnnouncer', async () => {
    const announceSpy = vi.spyOn(liveAnnouncer, 'announce');
    const fixture = TestBed.createComponent(ToastContainer);

    const id1 = service.info('Cart updated', 'Added <script>alert(1)</script>');
    const id1Dup = service.info('Cart updated', 'Added <script>alert(1)</script>');
    expect(id1Dup).toBe(id1);
    expect(service.count()).toBe(1);
    expect(announceSpy).toHaveBeenCalledTimes(2);
    expect(announceSpy).toHaveBeenLastCalledWith(
      'Cart updated. Added <script>alert(1)</script>',
      'polite',
    );

    service.success('Item 2');
    service.warning('Item 3');
    service.error('Item 4', 'Bounded queue');
    await fixture.whenStable();

    expect(service.count()).toBe(3);
    expect(announceSpy).toHaveBeenLastCalledWith('Item 4. Bounded queue', 'assertive');

    const rendered = fixture.nativeElement.querySelectorAll('.ui-toast');
    expect(rendered.length).toBe(3);
    expect(fixture.nativeElement.querySelector('script')).toBeNull();
    // Visual cards must NOT duplicate live regions inside <app-root>
    expect(fixture.nativeElement.querySelector('[aria-live], [role="alert"], [role="status"]')).toBeNull();
  });

  it('auto-dismisses after duration, pauses cleanly on hover/focus, and preserves persistent toasts', () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(ToastContainer);

    const transientId = service.success('Saved', 'Profile updated', { durationMs: 2000 });
    const persistentId = service.error('Payment pending sync', undefined, { persistent: true });
    fixture.detectChanges();

    service.pauseTimer(transientId);
    vi.advanceTimersByTime(3000);
    expect(service.toasts().some((t) => t.id === transientId)).toBe(true);

    service.resumeTimer(transientId);
    vi.advanceTimersByTime(2100);
    fixture.detectChanges();
    expect(service.toasts().some((t) => t.id === transientId)).toBe(false);
    expect(service.toasts().some((t) => t.id === persistentId)).toBe(true);

    const dismissBtn = fixture.nativeElement.querySelector('.ui-toast__dismiss') as HTMLButtonElement;
    dismissBtn.click();
    fixture.detectChanges();
    expect(service.count()).toBe(0);

    service.warning('Cancellation unconfirmed', 'Retry status.', { dedupeKey: 'cancel-55' });
    expect(service.count()).toBe(1);
    service.dismissByDedupeKey('cancel-55');
    expect(service.count()).toBe(0);
  });

  it('keeps LiveAnnouncer live region outside aria-hidden container during standard dialogs, nested Drawer+ConfirmDialog, and after modal closure', async () => {
    const dialogService = TestBed.inject(DialogService);
    const confirmService = TestBed.inject(ConfirmDialogService);
    const hostFixture = TestBed.createComponent(ToastModalHostComponent);
    await hostFixture.whenStable();

    // 1. Standard modal dialog open: <aside> inside host may sit within aria-hidden root,
    // while CDK LiveAnnouncer remains in document.body outside aria-hidden.
    const dlgRef = dialogService.open(ModalProbeComponent);
    await new Promise((r) => setTimeout(r, 0));

    service.success('Address saved', 'Delivery preference updated.');
    await new Promise((r) => setTimeout(r, 120));

    const liveEl = document.body.querySelector('.cdk-live-announcer-element') as HTMLElement | null;
    expect(liveEl).not.toBeNull();
    expect(hostFixture.nativeElement.contains(liveEl)).toBe(false);
    expect(liveEl?.getAttribute('aria-live')).toBe('polite');
    expect(liveEl?.textContent).toContain('Address saved. Delivery preference updated.');
    expect(overlayContainer.getContainerElement().querySelector('.brevik-dialog-pane')?.contains(document.activeElement)).toBe(true);

    dlgRef.close();
    await new Promise((r) => setTimeout(r, 0));

    // 2. Nested Drawer + Destructive ConfirmDialog
    hostFixture.componentInstance.drawerOpen.set(true);
    await hostFixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));

    const confirmSub = confirmService
      .confirm({ title: 'Clear Items?', message: 'Confirm clearing items.', variant: 'destructive' })
      .subscribe();
    await new Promise((r) => setTimeout(r, 0));

    service.error('Inventory Conflict', 'Only 1 unit remains.');
    await new Promise((r) => setTimeout(r, 120));

    expect(liveEl?.getAttribute('aria-live')).toBe('assertive');
    expect(liveEl?.textContent).toContain('Inventory Conflict. Only 1 unit remains.');
    expect(overlayContainer.getContainerElement().querySelector('[role="alertdialog"]')?.contains(document.activeElement)).toBe(true);

    // 3. After modal closure, announcements continue cleanly
    confirmSub.unsubscribe();
    overlayContainer.getContainerElement().querySelectorAll('.ui-confirm-dialog__actions button')[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    hostFixture.componentInstance.drawerOpen.set(false);
    await hostFixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));

    service.info('Session Ready', 'Returned to page context.');
    await new Promise((r) => setTimeout(r, 120));
    expect(liveEl?.getAttribute('aria-live')).toBe('polite');
    expect(liveEl?.textContent).toContain('Session Ready. Returned to page context.');
  });
});
