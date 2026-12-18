import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge, BadgeVariant } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { PRODUCT_FALLBACK_IMAGE, resolveProductMedia } from '../../../catalog/data/product.model';
import { InventoryStockStatus } from '../../../inventory/data/inventory.model';
import { AdminInventoryRow } from '../../data/admin-inventory.model';
import { UnresolvedAddStockRecord } from '../../data/admin-inventory-mutation-registry.service';
import { calculatePhysicalStock } from '../../data/admin-inventory.utils';

@Component({
  selector: 'app-admin-inventory-table',
  standalone: true,
  imports: [DatePipe, DecimalPipe, RouterLink, Badge, Button, ProductImage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-inventory-table.html',
  styleUrl: './admin-inventory-table.scss',
})
export class AdminInventoryTable {
  readonly rows = input.required<readonly AdminInventoryRow[]>();
  readonly busy = input<boolean>(false);
  readonly unresolvedMap = input<ReadonlyMap<number, UnresolvedAddStockRecord>>(new Map());

  readonly adjustRequested = output<AdminInventoryRow>();

  protected mediaSrc(row: AdminInventoryRow): string {
    if (!row.product) {
      return PRODUCT_FALLBACK_IMAGE;
    }
    return resolveProductMedia(row.product).src;
  }

  protected statusVariant(status: InventoryStockStatus): BadgeVariant {
    switch (status) {
      case 'OUT_OF_STOCK':
        return 'error';
      case 'LOW_STOCK':
        return 'warning';
      case 'IN_STOCK':
      default:
        return 'success';
    }
  }

  protected statusLabel(status: InventoryStockStatus): string {
    switch (status) {
      case 'OUT_OF_STOCK':
        return 'OUT OF STOCK';
      case 'LOW_STOCK':
        return 'LOW STOCK';
      case 'IN_STOCK':
      default:
        return 'IN STOCK';
    }
  }

  protected physicalLabel(row: AdminInventoryRow): string {
    const total = calculatePhysicalStock(
      row.inventory.availableQuantity,
      row.inventory.reservedQuantity,
    );
    return total === 'overflow' ? 'Capacity Overflow' : total.toLocaleString('en-IN');
  }

  protected hasUnresolved(productId: number): boolean {
    return this.unresolvedMap().has(productId);
  }
}
