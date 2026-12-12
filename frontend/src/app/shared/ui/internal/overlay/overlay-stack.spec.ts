import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { OverlayScrollLockService } from './overlay-scroll-lock.service';
import { OverlayStackService } from './overlay-stack.service';

@Component({ standalone: true, template: '<main><h1>Fallback Target</h1></main>' })
class DummyPageComponent {}

describe('OverlayStackService & OverlayScrollLockService', () => {
  let scrollLock: OverlayScrollLockService;
  let stack: OverlayStackService;
  let router: Router;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: '', component: DummyPageComponent },
          { path: 'next', component: DummyPageComponent },
        ]),
      ],
    }).compileComponents();

    scrollLock = TestBed.inject(OverlayScrollLockService);
    stack = TestBed.inject(OverlayStackService);
    router = TestBed.inject(Router);
  });

  afterEach(() => {
    scrollLock.releaseAll();
  });

  it('keeps background scroll locked across nested overlays until the final lock is released', () => {
    scrollLock.acquire('drawer-1');
    expect(scrollLock.lockCount()).toBe(1);
    expect(scrollLock.isLocked()).toBe(true);

    scrollLock.acquire('dialog-2');
    expect(scrollLock.lockCount()).toBe(2);
    expect(scrollLock.isLocked()).toBe(true);

    scrollLock.release('dialog-2');
    expect(scrollLock.lockCount()).toBe(1);
    expect(scrollLock.isLocked()).toBe(true);

    scrollLock.release('drawer-1');
    expect(scrollLock.lockCount()).toBe(0);
    expect(scrollLock.isLocked()).toBe(false);
  });

  it('closes active stacked overlays cleanly on router navigation and restores fallback focus when trigger is removed', async () => {
    const fixture = TestBed.createComponent(DummyPageComponent);
    await fixture.whenStable();

    let closedCalls = 0;
    const removedButton = document.createElement('button');
    stack.register({
      id: 'overlay-a',
      triggerElement: removedButton,
      close: () => {
        closedCalls += 1;
      },
    });
    scrollLock.acquire('overlay-a');

    await router.navigateByUrl('/next');
    expect(closedCalls).toBe(1);
    expect(stack.activeCount()).toBe(0);
    expect(scrollLock.isLocked()).toBe(false);

    stack.restoreFocus(removedButton);
    expect(document.activeElement?.textContent).toContain('Fallback Target');
  });
});
