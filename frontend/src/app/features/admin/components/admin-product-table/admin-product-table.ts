import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { ProductDto, resolveProductMedia } from '../../../catalog/data/product.model';

@Component({
  selector: 'app-admin-product-table',
  standalone: true,
  imports: [CurrencyPipe, Badge, Button, ProductImage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-product-table.html',
  styleUrl: './admin-product-table.scss',
})
export class AdminProductTable {
  readonly products = input.required<readonly ProductDto[]>();
  readonly busy = input<boolean>(false);

  readonly editRequested = output<ProductDto>();
  readonly deactivateRequested = output<ProductDto>();

  protected mediaSrc(product: ProductDto): string {
    return resolveProductMedia(product).src;
  }

  protected categoryLabel(product: ProductDto): string {
    return product.categoryName?.trim() || `Category #${product.categoryId}`;
  }
}
