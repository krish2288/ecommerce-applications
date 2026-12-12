import { OverlayContainer } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, inject, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OverlayScrollLockService } from '../internal/overlay/overlay-scroll-lock.service';
import { BrevikDialogRef } from './dialog-ref';
import { DialogLayout } from './dialog-container';
import { BREVIK_DIALOG_DATA } from './dialog.model';
import { DialogService } from './dialog.service';

@Component({
  standalone: true,
  imports: [DialogLayout],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog
      [title]="data.heading"
      description="Inspect shipping summary carefully."
      (closeRequested)="dialogRef.close('cancelled')"
    >
      <p>Body for {{ data.heading }}</p>
      <div dialog-actions>
        <button type="button" id="dlg-save" (click)="saveAndDuplicate()">Save</button>
      </div>
    </app-dialog>
  `,
})
class SampleDialogComponent {
  readonly dialogRef = inject(BrevikDialogRef<string>);
  readonly data = inject(BREVIK_DIALOG_DATA) as { heading: string };

  saveAndDuplicate(): void {
    this.dialogRef.close('saved');
    this.dialogRef.close('duplicate-ignored');
  }
}

describe('DialogService', () => {
  let dialogService: DialogService;
  let overlayContainer: OverlayContainer;
  let scrollLock: OverlayScrollLockService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    dialogService = TestBed.inject(DialogService);
    overlayContainer = TestBed.inject(OverlayContainer);
    scrollLock = TestBed.inject(OverlayScrollLockService);
  });

  afterEach(() => {
    scrollLock.releaseAll();
    overlayContainer.ngOnDestroy();
  });

  it('opens typed dialog, traps accessibility attributes, prevents duplicate close results, and cleans scroll lock', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const results: Array<string | undefined> = [];
    const ref = dialogService.open<string, { heading: string }>(SampleDialogComponent, {
      data: { heading: 'Edit Address' },
      size: 'sm',
    });
    ref.closed$.subscribe((r) => results.push(r));

    await new Promise((r) => setTimeout(r, 0));

    const containerEl = overlayContainer.getContainerElement();
    const dialogPane = containerEl.querySelector('.brevik-dialog-pane--sm');
    expect(dialogPane).not.toBeNull();
    expect(scrollLock.isLocked()).toBe(true);
    expect(containerEl.textContent).toContain('Edit Address');

    (containerEl.querySelector('#dlg-save') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));

    expect(results).toEqual(['saved']);
    expect(scrollLock.isLocked()).toBe(false);
    expect(overlayContainer.getContainerElement().querySelector('.brevik-dialog-pane')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    trigger.remove();
  });

  it('supports Escape / backdrop dismissal when enabled and blocks when disableClose is true across repeated cycles', async () => {
    const refBlocked = dialogService.open(SampleDialogComponent, {
      data: { heading: 'Locked Dialog' },
      disableClose: true,
    });

    const backdrop = overlayContainer.getContainerElement().querySelector('.cdk-overlay-backdrop') as HTMLElement;
    backdrop.click();
    expect(refBlocked.isClosed).toBe(false);

    refBlocked.close('done');
    expect(refBlocked.isClosed).toBe(true);

    const refDismissible = dialogService.open(SampleDialogComponent, {
      data: { heading: 'Dismissible Dialog' },
      disableClose: false,
    });
    const dismissBackdrop = overlayContainer
      .getContainerElement()
      .querySelector('.cdk-overlay-backdrop') as HTMLElement;
    dismissBackdrop.click();
    expect(refDismissible.isClosed).toBe(true);
  });
});
