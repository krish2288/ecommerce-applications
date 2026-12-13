import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { CartItemDto, CartMutationResult } from './cart.model';
import { CartStore } from './cart.store';

/**
 * Shared interaction coordinator for cart mutations across `CartPage` and `CartDrawer`.
 * Centralizes confirmation dialogs, backend-confirmed toasts, and consistent error feedback.
 */
@Injectable({ providedIn: 'root' })
export class CartActionsService {
  private readonly cartStore = inject(CartStore);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);

  async updateItemQuantity(
    item: CartItemDto,
    nextQuantity: number,
  ): Promise<CartMutationResult> {
    const res = await this.cartStore.updateQuantity(item.productId, nextQuantity);
    this.notifyMutationOutcome(
      res,
      nextQuantity === 0 ? 'Item removed' : 'Bag updated',
      nextQuantity === 0
        ? `${item.productName} removed from your bag.`
        : `${item.productName} quantity set to ${nextQuantity}.`,
    );
    return res;
  }

  async removeItem(item: CartItemDto): Promise<CartMutationResult> {
    const res = await this.cartStore.removeItem(item.productId);
    this.notifyMutationOutcome(
      res,
      'Item removed',
      `${item.productName} removed from your shopping bag.`,
    );
    return res;
  }

  async clearBagWithConfirm(): Promise<boolean> {
    if (this.cartStore.isMutating() || this.cartStore.items().length === 0) {
      return false;
    }

    const confirmed = await firstValueFrom(
      this.confirmDialog.confirm({
        title: 'Clear shopping bag?',
        message:
          'All items currently in your shopping bag will be removed. You can continue adding items anytime.',
        confirmLabel: 'Clear Bag',
        cancelLabel: 'Keep Items',
        variant: 'destructive',
      }),
    );

    if (!confirmed) {
      return false;
    }

    const res = await this.cartStore.clearCart();
    this.notifyMutationOutcome(
      res,
      'Shopping bag cleared',
      'All items have been removed from your bag.',
    );
    return res.ok;
  }

  private notifyMutationOutcome(
    res: CartMutationResult,
    successTitle: string,
    successMessage: string,
  ): void {
    if (res.outcome === 'aborted-session' || res.errorCode === 'DUPLICATE_IN_FLIGHT') {
      return;
    }
    if (res.ok) {
      this.toast.success(successTitle, successMessage);
      return;
    }
    if (res.outcome === 'uncertain-reconciled' || res.outcome === 'uncertain-failed') {
      this.toast.warning('Bag sync check', res.message);
      return;
    }
    this.toast.error('Unable to update bag', res.message);
  }
}
