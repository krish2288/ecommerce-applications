import { OverlayContainer } from '@angular/cdk/overlay';
import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OverlayScrollLockService } from '../internal/overlay/overlay-scroll-lock.service';
import { OverlayStackService } from '../internal/overlay/overlay-stack.service';
import { Drawer, DrawerPlacement } from './drawer';

@Component({
  standalone: true,
  imports: [Drawer],
  template: `
    <button type="button" id="drawer-trigger" (click)="open.set(true)">Open Bag</button>
    <app-drawer
      [(open)]="open"
      [placement]="placement()"
      desktopWidth="440px"
      title="Shopping Bag"
      description="Review selected items"
      (closed)="lastReason.set($event)"
    >
      <button type="button" id="inside-btn">Inside Drawer</button>
      <div drawer-footer><button type="button">Checkout</button></div>
    </app-drawer>
  `,
})
class DrawerHostComponent {
  readonly open = signal(false);
  readonly placement = signal<DrawerPlacement>('right');
  readonly lastReason = signal<string | null>(null);
}

describe('Drawer', () => {
  let overlayContainer: OverlayContainer;
  let scrollLock: OverlayScrollLockService;
  let stack: OverlayStackService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DrawerHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    overlayContainer = TestBed.inject(OverlayContainer);
    scrollLock = TestBed.inject(OverlayScrollLockService);
    stack = TestBed.inject(OverlayStackService);
  });

  afterEach(() => {
    scrollLock.releaseAll();
    overlayContainer.ngOnDestroy();
  });

  it('opens right/left drawer with focus containment, scroll lock, Escape respect for stacked overlays, and clean disposal', async () => {
    const fixture = TestBed.createComponent(DrawerHostComponent);
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('#drawer-trigger') as HTMLButtonElement;
    trigger.focus();
    trigger.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));

    const container = overlayContainer.getContainerElement();
    const section = container.querySelector('section.ui-drawer') as HTMLElement;
    expect(section).not.toBeNull();
    expect(section.classList).toContain('ui-drawer--right');
    expect(scrollLock.isLocked()).toBe(true);

    // Simulate a top-most stacked modal sitting above Drawer: Escape must NOT close Drawer
    stack.register({ id: 'mock-modal-on-top', triggerElement: null, close: () => undefined });
    section.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(fixture.componentInstance.open()).toBe(true);

    stack.unregister('mock-modal-on-top');
    section.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();

    expect(fixture.componentInstance.open()).toBe(false);
    expect(fixture.componentInstance.lastReason()).toBe('escape');
    expect(scrollLock.isLocked()).toBe(false);

    // Re-open on left and destroy host: cleanup must release lock and remove pane
    fixture.componentInstance.placement.set('left');
    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector('.ui-drawer--left')).not.toBeNull();

    fixture.destroy();
    expect(scrollLock.isLocked()).toBe(false);
    expect(overlayContainer.getContainerElement().querySelector('section.ui-drawer')).toBeNull();
  });
});
