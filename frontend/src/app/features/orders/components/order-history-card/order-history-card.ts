import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { PRODUCT_FALLBACK_IMAGE } from '../../../catalog/data/product.model';
import { OrderHistoryCardViewModel, OrderHistoryQuery } from '../../data/order-history.model';
import { OrderHistoryStatus } from '../order-history-status/order-history-status';

@Component({
  selector: 'app-order-history-card',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, RouterLink, ProductImage, OrderHistoryStatus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-history-card.html',
  styleUrl: './order-history-card.scss',
})
export class OrderHistoryCard {
  readonly vm = input.required<OrderHistoryCardViewModel>();
  readonly currentQuery = input<OrderHistoryQuery | null>(null);

  protected readonly fallbackImage = PRODUCT_FALLBACK_IMAGE;
}
