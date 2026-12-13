import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductGrid } from '../../../../shared/commerce/product-grid/product-grid';
import { CatalogLoadStatus } from '../../../home/data/home-catalog.store';
import { RelatedProductsStatus } from '../../data/product-details.store';
import { ProductDto } from '../../data/product.model';

@Component({
  selector: 'app-related-products',
  standalone: true,
  imports: [RouterLink, ProductGrid],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './related-products.html',
  styleUrl: './related-products.scss',
})
export class RelatedProducts {
  readonly categoryId = input.required<number>();
  readonly categoryName = input<string | null>(null);
  readonly products = input<readonly ProductDto[]>([]);
  readonly status = input<RelatedProductsStatus>('idle');
  readonly errorMessage = input<string | null>(null);

  readonly retry = output<void>();
  readonly browseAll = output<void>();

  protected readonly gridStatus = computed<CatalogLoadStatus>(() => {
    const current = this.status();
    if (current === 'loading') {
      return 'loading';
    }
    if (current === 'error') {
      return 'error';
    }
    if (current === 'loaded') {
      return 'loaded';
    }
    return 'idle';
  });

  protected readonly headingText = computed(() => {
    const name = this.categoryName()?.trim();
    return name ? `More in ${name}` : 'Related Products';
  });

  protected readonly viewAllLabel = computed(() => {
    const name = this.categoryName()?.trim();
    return name ? `View all ${name}` : 'View all catalog';
  });
}
