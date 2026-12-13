import { ChangeDetectionStrategy, Component, output } from '@angular/core';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';

@Component({
  selector: 'app-cart-empty-state',
  standalone: true,
  imports: [EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-empty-state
      icon="cart"
      title="Your shopping bag is empty"
      description="Explore curated electronics, workspace tools, and everyday essentials to start building your bag."
      actionLabel="Continue Shopping"
      (actionClick)="continueShopping.emit()"
    />
  `,
})
export class CartEmptyState {
  readonly continueShopping = output<void>();
}
