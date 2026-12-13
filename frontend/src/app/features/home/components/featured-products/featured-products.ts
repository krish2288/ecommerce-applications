import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductGrid } from '../../../../shared/commerce/product-grid/product-grid';
import { HomeCatalogStore } from '../../data/home-catalog.store';

@Component({
  selector: 'app-featured-products',
  standalone: true,
  imports: [RouterLink, ProductGrid],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './featured-products.html',
  styleUrl: './featured-products.scss',
})
export class FeaturedProducts {
  protected readonly homeCatalog = inject(HomeCatalogStore);
}
