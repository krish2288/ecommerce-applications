import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { PRODUCT_FALLBACK_IMAGE, resolveProductMedia } from '../../../catalog/data/product.model';
import { describeItemReservationStatus } from '../../data/order-status.utils';
import { OrderItemDto, OrderItemReservationStatus } from '../../data/order.model';

@Component({
  selector: 'app-confirmation-order-items',
  standalone: true,
  imports: [CurrencyPipe, ProductImage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './confirmation-order-items.html',
  styleUrl: './confirmation-order-items.scss',
})
export class ConfirmationOrderItems {
  readonly items = input.required<readonly OrderItemDto[]>();
  readonly currency = input<string>('INR');
  readonly paidConfirmed = input<boolean>(false);

  protected resolveItemImage(item: OrderItemDto): string {
    return resolveProductMedia({
      sku: item.productSku ?? '',
      imageUrl: null,
    }).src;
  }

  protected readonly fallbackImage = PRODUCT_FALLBACK_IMAGE;

  protected itemStatusLabel(status: OrderItemReservationStatus): string {
    return describeItemReservationStatus(status);
  }

  protected itemStatusClass(status: OrderItemReservationStatus): string {
    switch (status) {
      case 'CONFIRMED':
      case 'RESERVED':
        return 'conf-item__badge--success';
      case 'FAILED':
      case 'RELEASED':
        return 'conf-item__badge--error';
      default:
        return 'conf-item__badge--pending';
    }
  }
}
