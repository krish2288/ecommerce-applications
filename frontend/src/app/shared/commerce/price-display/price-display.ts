import { CurrencyPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-price-display',
  standalone: true,
  imports: [CurrencyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './price-display.html',
  styleUrl: './price-display.scss',
})
export class PriceDisplay {
  readonly price = input.required<number>();
  readonly finalPrice = input.required<number>();
  readonly discountPercentage = input<number>(0);
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly showBadge = input<boolean>(false);

  protected readonly hasDiscount = computed(() => {
    const pct = this.discountPercentage();
    const base = this.price();
    const finalVal = this.finalPrice();
    return Number.isFinite(pct) && pct > 0 && Number.isFinite(base) && Number.isFinite(finalVal) && finalVal < base;
  });

  protected readonly roundedDiscount = computed(() =>
    Math.round(this.discountPercentage()),
  );
}
