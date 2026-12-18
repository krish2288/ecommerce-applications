import { CurrencyPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { take } from 'rxjs';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { Drawer, DrawerCloseReason } from '../../../../shared/ui/drawer/drawer';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Textarea } from '../../../../shared/ui/textarea/textarea';
import { formatCurrencyAmount } from '../../../../core/utils/monetary.utils';
import { PaymentDto } from '../../../payments/data/payment.model';
import { AdminRefundEligibility, AdminRefundMode } from '../../data/admin-payment.model';
import {
  parseExactRefundAmountInputCents,
  validateRefundReasonInput,
} from '../../data/admin-payment.utils';

export interface RefundDrawerSubmitPayload {
  readonly paymentId: number;
  readonly mode: AdminRefundMode;
  readonly amountCents: number;
  readonly reason: string;
}

@Component({
  selector: 'app-admin-payment-refund-drawer',
  standalone: true,
  imports: [CurrencyPipe, Badge, Button, Drawer, Icon, Input, Textarea],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-payment-refund-drawer.html',
  styleUrl: './admin-payment-refund-drawer.scss',
})
export class AdminPaymentRefundDrawer {
  private readonly confirmDialog = inject(ConfirmDialogService);

  readonly open = input(false);
  readonly mode = input<AdminRefundMode>('partial');
  readonly payment = input<PaymentDto | null>(null);
  readonly eligibility = input<AdminRefundEligibility | null>(null);
  readonly mutating = input(false);
  readonly serverError = input<string | null>(null);

  readonly closed = output<void>();
  readonly submitRequested = output<RefundDrawerSubmitPayload>();

  protected readonly amountInput = signal('');
  protected readonly reasonInput = signal('');
  protected readonly amountTouched = signal(false);
  protected readonly reasonTouched = signal(false);
  protected readonly confirming = signal(false);

  private lastContextKey = '';

  protected readonly drawerTitle = computed(() =>
    this.mode() === 'full' ? 'Refund Remaining Balance' : 'Issue Partial Refund',
  );

  protected readonly drawerDescription = computed(() => {
    const pay = this.payment();
    return pay ? `${pay.paymentReference} · Order #${pay.orderId}` : null;
  });

  protected readonly recordCurrency = computed(
    () => this.payment()?.currency?.trim().toUpperCase() || 'INR',
  );

  protected readonly remainingCents = computed(
    () => this.eligibility()?.remainingBalanceCents ?? null,
  );

  protected readonly parsedPartialAmount = computed(() =>
    parseExactRefundAmountInputCents(this.amountInput(), this.recordCurrency()),
  );

  protected readonly amountHint = computed<string>(() => {
    const rem = this.remainingCents();
    const cur = this.recordCurrency();
    return rem !== null
      ? `Enter between ${formatCurrencyAmount(0.01, cur)} and ${formatCurrencyAmount(rem / 100, cur)}`
      : `Enter a positive ${cur} amount`;
  });

  protected readonly effectiveAmountCents = computed<number | null>(() => {
    const rem = this.remainingCents();
    if (rem === null || rem <= 0) {
      return null;
    }
    if (this.mode() === 'full') {
      return rem;
    }
    const parsed = this.parsedPartialAmount();
    return parsed.ok ? parsed.cents : null;
  });

  protected readonly amountError = computed<string>(() => {
    if (this.mode() === 'full' || !this.amountTouched()) {
      return '';
    }
    const rem = this.remainingCents();
    const parsed = this.parsedPartialAmount();
    if (!parsed.ok) {
      return parsed.message;
    }
    if (rem !== null && parsed.cents > rem) {
      return `Requested amount cannot exceed the remaining refundable balance of ${formatCurrencyAmount(rem / 100, this.recordCurrency())}.`;
    }
    return '';
  });

  protected readonly parsedReason = computed(() => validateRefundReasonInput(this.reasonInput()));

  protected readonly reasonError = computed<string>(() => {
    if (!this.reasonTouched()) {
      return '';
    }
    const check = this.parsedReason();
    return check.ok ? '' : check.message;
  });

  protected readonly postRefundPreview = computed<{
    readonly afterRefundCents: number;
    readonly resultingStatus: 'PARTIALLY_REFUNDED' | 'REFUNDED';
  } | null>(() => {
    const rem = this.remainingCents();
    const refundCents = this.effectiveAmountCents();
    if (rem === null || refundCents === null || refundCents > rem) {
      return null;
    }
    const afterRefundCents = rem - refundCents;
    return {
      afterRefundCents,
      resultingStatus: afterRefundCents === 0 ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
    };
  });

  protected readonly canReview = computed(() => {
    const pay = this.payment();
    const elig = this.eligibility();
    const rem = this.remainingCents();
    const amountCents = this.effectiveAmountCents();
    const reason = this.parsedReason();
    return Boolean(
      pay &&
        elig?.eligible &&
        rem !== null &&
        amountCents !== null &&
        amountCents >= 1 &&
        amountCents <= rem &&
        reason.ok &&
        !this.mutating() &&
        !this.confirming(),
    );
  });

  protected readonly isDirty = computed(
    () =>
      (this.mode() === 'partial' && this.amountInput().trim().length > 0) ||
      this.reasonInput().trim().length > 0,
  );

  constructor() {
    effect(() => {
      const isOpen = this.open();
      const payId = this.payment()?.id ?? 0;
      const mode = this.mode();

      untracked(() => {
        if (!isOpen) {
          this.lastContextKey = '';
          this.confirming.set(false);
          return;
        }
        const key = `${payId}:${mode}`;
        if (key !== this.lastContextKey) {
          this.lastContextKey = key;
          this.amountInput.set('');
          this.reasonInput.set('');
          this.amountTouched.set(false);
          this.reasonTouched.set(false);
          this.confirming.set(false);
        }
      });
    });
  }

  protected onReviewRefund(): void {
    this.amountTouched.set(true);
    this.reasonTouched.set(true);

    const pay = this.payment();
    const amountCents = this.effectiveAmountCents();
    const reason = this.parsedReason();
    const preview = this.postRefundPreview();
    if (!pay || amountCents === null || !reason.ok || !preview || !this.canReview()) {
      return;
    }

    const cur = this.recordCurrency();
    const amountText = formatCurrencyAmount(amountCents / 100, cur);
    const afterText = formatCurrencyAmount(preview.afterRefundCents / 100, cur);
    const zeroText = formatCurrencyAmount(0, cur);
    const impactNote =
      preview.resultingStatus === 'REFUNDED'
        ? `Resulting payment status: REFUNDED (${zeroText} remaining). Future fulfillment progression for Order #${pay.orderId} will be blocked.`
        : `Resulting payment status: PARTIALLY_REFUNDED (${afterText} remaining).`;

    this.confirming.set(true);
    this.confirmDialog
      .confirm({
        title: 'Confirm Simulated Refund',
        message: `Issue ${this.mode() === 'full' ? 'remaining-balance' : 'partial'} refund of ${amountText} on ${pay.paymentReference} (Order #${pay.orderId})?\n\n${impactNote}\n\nReason: "${reason.trimmed}"\n\nSimulated gateway only: no real money will transfer, and this refund will NOT automatically restore inventory stock or initiate a physical return.`,
        variant: 'destructive',
        confirmLabel: 'Issue Refund',
        cancelLabel: 'Back to Form',
      })
      .pipe(take(1))
      .subscribe((confirmed) => {
        this.confirming.set(false);
        if (!confirmed || !this.open() || this.mutating()) {
          return;
        }
        this.submitRequested.emit({
          paymentId: pay.id,
          mode: this.mode(),
          amountCents,
          reason: reason.trimmed,
        });
      });
  }

  protected onDrawerClosed(reason: DrawerCloseReason): void {
    if (reason === 'programmatic') {
      return;
    }
    this.onRequestClose();
  }

  protected onRequestClose(): void {
    if (this.mutating() || this.confirming()) {
      return;
    }
    if (!this.isDirty()) {
      this.closed.emit();
      return;
    }
    this.confirming.set(true);
    this.confirmDialog
      .confirm({
        title: 'Discard Refund Draft?',
        message: 'Unsaved refund amount or reason notes will be discarded.',
        variant: 'standard',
        confirmLabel: 'Discard Draft',
        cancelLabel: 'Keep Editing',
      })
      .pipe(take(1))
      .subscribe((confirmed) => {
        this.confirming.set(false);
        if (confirmed) {
          this.closed.emit();
        }
      });
  }
}
