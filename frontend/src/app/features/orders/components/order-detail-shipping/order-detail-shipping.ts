import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-order-detail-shipping',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-detail-shipping.html',
  styleUrl: './order-detail-shipping.scss',
})
export class OrderDetailShipping {
  readonly shippingAddress = input.required<string>();

  protected readonly hasAddress = computed(() => Boolean(this.shippingAddress()?.trim()));
}
