import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  ProductDto,
  resolveProductMedia,
} from '../../../features/catalog/data/product.model';
import { PriceDisplay } from '../price-display/price-display';
import { ProductImage } from '../product-image/product-image';

@Component({
  selector: 'app-product-card',
  standalone: true,
  imports: [RouterLink, ProductImage, PriceDisplay],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-card.html',
  styleUrl: './product-card.scss',
})
export class ProductCard {
  readonly product = input.required<ProductDto>();
  readonly layout = input<'vertical' | 'compact'>('vertical');

  protected readonly media = computed(() => resolveProductMedia(this.product()));

  protected readonly hasDiscount = computed(() => {
    const p = this.product();
    return p.discountPercentage > 0 && p.finalPrice < p.price;
  });

  protected readonly discountLabel = computed(
    () => `-${Math.round(this.product().discountPercentage)}%`,
  );

  protected readonly accessibleLabel = computed(() => {
    const p = this.product();
    return p.brand ? `${p.brand} ${p.name}` : p.name;
  });
}
