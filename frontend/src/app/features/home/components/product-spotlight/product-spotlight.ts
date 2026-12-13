import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HomeCatalogStore } from '../../data/home-catalog.store';

@Component({
  selector: 'app-product-spotlight',
  standalone: true,
  imports: [CurrencyPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-spotlight.html',
  styleUrl: './product-spotlight.scss',
})
export class ProductSpotlight {
  protected readonly homeCatalog = inject(HomeCatalogStore);

  protected readonly spotlight = this.homeCatalog.spotlightProduct;

  protected readonly productRoute = computed(() => {
    const p = this.spotlight();
    return p ? ['/products', p.id] : ['/catalog'];
  });
}
