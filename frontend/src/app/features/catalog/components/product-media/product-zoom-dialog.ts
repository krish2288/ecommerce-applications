import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { BREVIK_DIALOG_DATA } from '../../../../shared/ui/dialog/dialog.model';
import { BrevikDialogRef } from '../../../../shared/ui/dialog/dialog-ref';
import { DialogLayout } from '../../../../shared/ui/dialog/dialog-container';

export interface ProductMediaZoomData {
  readonly src: string;
  readonly alt: string;
  readonly brand: string | null;
  readonly isPlaceholder: boolean;
}

@Component({
  selector: 'app-product-zoom-dialog',
  standalone: true,
  imports: [DialogLayout, ProductImage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog
      [title]="data.alt"
      [description]="caption()"
      closeLabel="Close product image preview"
      (closeRequested)="dialogRef.close()"
    >
      <div class="pdp-zoom-frame">
        <app-product-image
          [src]="data.src"
          [alt]="data.alt"
          aspectRatio="4 / 3"
          loading="eager"
          fetchPriority="high"
        />
      </div>
    </app-dialog>
  `,
  styles: [
    `
      .pdp-zoom-frame {
        border: 1px solid var(--border-default);
        border-radius: var(--radius-md);
        overflow: hidden;
        background-color: var(--bg-stone);
      }
    `,
  ],
})
export class ProductZoomDialog {
  protected readonly data = inject<ProductMediaZoomData>(BREVIK_DIALOG_DATA);
  protected readonly dialogRef = inject(BrevikDialogRef<void>);

  protected readonly caption = computed(() => {
    const brandPrefix = this.data.brand ? `${this.data.brand} — ` : '';
    return this.data.isPlaceholder
      ? `${brandPrefix}Studio photography placeholder representation.`
      : `${brandPrefix}Full-scale product showcase view.`;
  });
}
