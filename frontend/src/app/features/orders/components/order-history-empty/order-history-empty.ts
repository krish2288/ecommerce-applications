import { ChangeDetectionStrategy, Component, output } from '@angular/core';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';

@Component({
  selector: 'app-order-history-empty',
  standalone: true,
  imports: [EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-empty-state
      icon="cart"
      title="No orders placed yet"
      description="Orders you complete in BREVIK will appear here with authoritative payment status, itemized snapshots, and printable receipts."
      actionLabel="Continue Shopping"
      (actionClick)="browseRequested.emit()"
    />
  `,
})
export class OrderHistoryEmpty {
  readonly browseRequested = output<void>();
}
