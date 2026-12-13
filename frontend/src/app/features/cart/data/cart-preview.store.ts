import { inject, Injectable } from '@angular/core';
import { CartStore } from './cart.store';

/**
 * Compatibility facade delegating cleanly to the canonical `CartStore`.
 * Preserves existing layout/header consumers without duplicating cart snapshots.
 */
@Injectable({ providedIn: 'root' })
export class CartPreviewStore {
  private readonly store = inject(CartStore);

  readonly cart = this.store.cart;
  readonly status = this.store.status;
  readonly errorMessage = this.store.errorMessage;
  readonly isLoading = this.store.isLoading;
  readonly hasError = this.store.hasError;
  readonly items = this.store.items;
  readonly totalItems = this.store.totalItems;
  readonly subtotal = this.store.subtotal;

  refresh(): void {
    this.store.refresh();
  }
}
