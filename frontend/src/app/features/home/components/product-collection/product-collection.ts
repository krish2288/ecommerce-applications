import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductGrid } from '../../../../shared/commerce/product-grid/product-grid';
import { HomeCatalogStore } from '../../data/home-catalog.store';

@Component({
  selector: 'app-product-collection',
  standalone: true,
  imports: [RouterLink, ProductGrid],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-collection.html',
  styleUrl: './product-collection.scss',
})
export class ProductCollection {
  protected readonly homeCatalog = inject(HomeCatalogStore);
}
