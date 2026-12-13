import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { ProductDto } from '../../../features/catalog/data/product.model';
import { CatalogLoadStatus } from '../../../features/home/data/home-catalog.store';
import { EmptyState } from '../../ui/empty-state/empty-state';
import { ErrorState } from '../../ui/error-state/error-state';
import { Skeleton } from '../../ui/skeleton/skeleton';
import { ProductCard } from '../product-card/product-card';

@Component({
  selector: 'app-product-grid',
  standalone: true,
  imports: [ProductCard, Skeleton, ErrorState, EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-grid.html',
  styleUrl: './product-grid.scss',
})
export class ProductGrid {
  readonly products = input.required<readonly ProductDto[]>();
  readonly status = input<CatalogLoadStatus>('idle');
  readonly errorMessage = input<string | null>(null);
  readonly skeletonCount = input<number>(4);
  readonly emptyTitle = input<string>('No products available');
  readonly emptyDescription = input<string | null>(null);
  readonly emptyActionLabel = input<string | null>(null);
  readonly desktopColumns = input<3 | 4>(4);

  readonly retry = output<void>();
  readonly emptyAction = output<void>();

  protected skeletonPlaceholders(): readonly number[] {
    return Array.from({ length: Math.max(1, this.skeletonCount()) }, (_, i) => i);
  }
}
