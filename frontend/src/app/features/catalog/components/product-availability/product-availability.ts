import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { Spinner } from '../../../../shared/ui/spinner/spinner';
import { PdpAvailabilitySummary } from '../../../inventory/data/inventory.model';

@Component({
  selector: 'app-product-availability',
  standalone: true,
  imports: [Button, Spinner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-availability.html',
  styleUrl: './product-availability.scss',
})
export class ProductAvailability {
  readonly summary = input.required<PdpAvailabilitySummary>();
  readonly retryCheck = output<void>();

  protected readonly toneClass = computed(() => {
    const s = this.summary();
    switch (s.kind) {
      case 'in-stock':
        return s.lowStock ? 'pdp-availability--warning' : 'pdp-availability--success';
      case 'out-of-stock':
      case 'product-unavailable':
        return 'pdp-availability--error';
      case 'insufficient-quantity':
      case 'service-unavailable':
        return 'pdp-availability--warning';
      case 'inventory-unavailable':
      case 'checking':
      default:
        return 'pdp-availability--neutral';
    }
  });
}
