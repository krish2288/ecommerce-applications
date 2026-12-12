import { OverlayContainer } from '@angular/cdk/overlay';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { OverlayScrollLockService } from '../internal/overlay/overlay-scroll-lock.service';
import { ConfirmDialogService } from './confirm-dialog.service';

describe('ConfirmDialogService', () => {
  let confirmService: ConfirmDialogService;
  let overlayContainer: OverlayContainer;
  let scrollLock: OverlayScrollLockService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    confirmService = TestBed.inject(ConfirmDialogService);
    overlayContainer = TestBed.inject(OverlayContainer);
    scrollLock = TestBed.inject(OverlayScrollLockService);
  });

  afterEach(() => {
    scrollLock.releaseAll();
    overlayContainer.ngOnDestroy();
  });

  it('focuses Cancel safely by default on destructive confirmations and never triggers onConfirm when cancelled', async () => {
    let executed = 0;
    const resultPromise = firstValueFrom(
      confirmService.confirm({
        title: 'Delete Address',
        message: 'This action removes the saved address.',
        variant: 'destructive',
        confirmLabel: 'Delete',
        cancelLabel: 'Keep Address',
        onConfirm: () => {
          executed += 1;
        },
      }),
    );

    await new Promise((r) => setTimeout(r, 0));

    const container = overlayContainer.getContainerElement();
    const roleEl = container.querySelector('[role="alertdialog"]');
    expect(roleEl).not.toBeNull();

    const buttons = Array.from(
      container.querySelectorAll('.ui-confirm-dialog__actions button'),
    ) as HTMLButtonElement[];
    expect(buttons.length).toBe(2);
    expect(document.activeElement).toBe(buttons[0]);
    expect(buttons[0].textContent).toContain('Keep Address');
    expect(buttons[1].classList).toContain('ui-btn--danger');

    buttons[0].click();
    expect(await resultPromise).toBe(false);
    expect(executed).toBe(0);
  });

  it('prevents duplicate async submissions while loading and resolves true once finished', async () => {
    let calls = 0;
    let resolveTask!: () => void;

    const resultPromise = firstValueFrom(
      confirmService.confirm({
        title: 'Confirm Refund',
        message: 'Issue partial refund for this payment?',
        confirmLabel: 'Issue Refund',
        onConfirm: () =>
          new Promise<void>((res) => {
            calls += 1;
            resolveTask = res;
          }),
      }),
    );

    await new Promise((r) => setTimeout(r, 0));

    const container = overlayContainer.getContainerElement();
    const buttons = Array.from(
      container.querySelectorAll('.ui-confirm-dialog__actions button'),
    ) as HTMLButtonElement[];
    const confirmBtn = buttons[1];

    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(confirmBtn.getAttribute('aria-busy')).toBe('true');

    confirmBtn.click();
    expect(calls).toBe(1);

    resolveTask();
    expect(await resultPromise).toBe(true);
    expect(scrollLock.isLocked()).toBe(false);
  });
});
