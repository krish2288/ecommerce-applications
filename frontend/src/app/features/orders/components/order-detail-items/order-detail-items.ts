import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { PRODUCT_FALLBACK_IMAGE, resolveProductMedia } from '../../../catalog/data/product.model';
import { describeItemReservationStatus } from '../../data/order-status.utils';
import { OrderItemDto, OrderItemReservationStatus } from '../../data/order.model';

@Component({
  selector: 'app-order-detail-items',
  standalone: true,
  imports: [CurrencyPipe, ProductImage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-detail-items.html',
  styleUrl: './order-detail-items.scss',
})
export class OrderDetailItems {
  readonly items = input.required<readonly OrderItemDto[]>();
  readonly currency = input<string>('INR');

  protected readonly fallbackImage = PRODUCT_FALLBACK_IMAGE;

  protected resolveItemImage(item: OrderItemDto): string {
    return resolveProductMedia({
      sku: item.productSku ?? '',
      imageUrl: null,
    }).src;
  }

  protected statusLabel(status: OrderItemReservationStatus): string {
    return describeItemReservationStatus(status);
  }

  protected statusClass(status: OrderItemReservationStatus): string {
    switch (status) {
      case 'CONFIRMED':
      case 'RESERVED':
        return 'od-items__badge od-items__badge--success';
      case 'FAILED':
        return 'od-items__badge od-items__badge--error';
      case 'RELEASED':
        return 'od-items__badge od-items__badge--neutral';
      default:
        return 'od-items__badge od-items__badge--pending';
    }
  }
}
