import { CdkDialogContainer, Dialog } from '@angular/cdk/dialog';
import { Overlay } from '@angular/cdk/overlay';
import { inject, Injectable, Injector, StaticProvider, TemplateRef, Type } from '@angular/core';
import { finalize } from 'rxjs';
import { createControlId } from '../internal/form-control-state';
import { OverlayScrollLockService } from '../internal/overlay/overlay-scroll-lock.service';
import { OverlayStackService } from '../internal/overlay/overlay-stack.service';
import { BrevikDialogRef } from './dialog-ref';
import { BREVIK_DIALOG_DATA, BrevikDialogConfig, DialogSize } from './dialog.model';

const DIALOG_WIDTH_MAP: Readonly<Record<DialogSize, string>> = {
  sm: '420px',
  md: '560px',
  lg: '760px',
};

@Injectable({ providedIn: 'root' })
export class DialogService {
  private readonly cdkDialog = inject(Dialog);
  private readonly overlay = inject(Overlay);
  private readonly injector = inject(Injector);
  private readonly scrollLock = inject(OverlayScrollLockService);
  private readonly overlayStack = inject(OverlayStackService);

  open<R = unknown, D = unknown>(
    componentOrTemplate: Type<unknown> | TemplateRef<unknown>,
    config: BrevikDialogConfig<D> = {},
  ): BrevikDialogRef<R> {
    const overlayId = createControlId('brevik-dialog');
    const size = config.size ?? 'md';
    const triggerElement = this.overlayStack.captureActiveElement();
    const shouldRestoreFocus = config.restoreFocus !== false;
    const preferredRestoreTarget =
      config.restoreFocus instanceof HTMLElement ? config.restoreFocus : triggerElement;

    const customPanelClasses = Array.isArray(config.panelClass)
      ? [...config.panelClass]
      : config.panelClass
        ? [config.panelClass]
        : [];

    this.scrollLock.acquire(overlayId);

    let brevikRef!: BrevikDialogRef<R>;

    const cdkRef = this.cdkDialog.open<R, D>(componentOrTemplate as Type<unknown>, {
      id: overlayId,
      data: config.data as D,
      role: config.role ?? 'dialog',
      ariaModal: true,
      ariaLabel: config.ariaLabel,
      ariaLabelledBy: config.ariaLabelledBy,
      ariaDescribedBy: config.ariaDescribedBy,
      disableClose: config.disableClose ?? false,
      hasBackdrop: true,
      backdropClass: ['brevik-backdrop'],
      panelClass: ['brevik-dialog-pane', `brevik-dialog-pane--${size}`, ...customPanelClasses],
      width: '100%',
      maxWidth: DIALOG_WIDTH_MAP[size],
      autoFocus: config.autoFocus ?? 'first-tabbable',
      restoreFocus: false,
      closeOnNavigation: config.closeOnNavigation ?? true,
      scrollStrategy: this.overlay.scrollStrategies.noop(),
      container: CdkDialogContainer,
      injector: this.injector,
      providers: (dialogRef): StaticProvider[] => {
        brevikRef = new BrevikDialogRef<R>(dialogRef);
        return [
          { provide: BrevikDialogRef, useValue: brevikRef },
          { provide: BREVIK_DIALOG_DATA, useValue: config.data },
        ];
      },
    });

    if (!brevikRef) {
      brevikRef = new BrevikDialogRef<R>(cdkRef);
    }

    this.overlayStack.register({
      id: overlayId,
      triggerElement: preferredRestoreTarget,
      close: () => brevikRef.close(undefined),
    });

    cdkRef.closed
      .pipe(
        finalize(() => {
          brevikRef.markDisposed();
          this.overlayStack.unregister(overlayId);
          this.scrollLock.release(overlayId);
          if (shouldRestoreFocus) {
            queueMicrotask(() => {
              this.overlayStack.restoreFocus(preferredRestoreTarget);
            });
          }
        }),
      )
      .subscribe();

    return brevikRef;
  }
}
