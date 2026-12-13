import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { DialogService } from '../../../../shared/ui/dialog/dialog.service';
import { Icon } from '../../../../shared/ui/icon/icon';
import { ProductDto, resolveProductMedia } from '../../data/product.model';
import { ProductMediaZoomData, ProductZoomDialog } from './product-zoom-dialog';

@Component({
  selector: 'app-product-media',
  standalone: true,
  imports: [ProductImage, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-media.html',
  styleUrl: './product-media.scss',
})
export class ProductMedia {
  private readonly dialog = inject(DialogService);

  readonly product = input.required<ProductDto>();

  protected readonly media = computed(() => resolveProductMedia(this.product()));

  protected readonly hasDiscount = computed(() => {
    const p = this.product();
    return p.discountPercentage > 0 && p.finalPrice < p.price;
  });

  protected readonly discountLabel = computed(
    () => `-${Math.round(this.product().discountPercentage)}%`,
  );

  protected openZoom(): void {
    const p = this.product();
    const resolved = this.media();
    this.dialog.open<void, ProductMediaZoomData>(ProductZoomDialog, {
      size: 'lg',
      ariaLabel: `Inspect full-size image of ${p.name}`,
      data: {
        src: resolved.src,
        alt: p.name,
        brand: p.brand,
        isPlaceholder: resolved.isFallback,
      },
    });
  }
}
