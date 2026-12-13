import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import {
  CheckoutProgress,
  CheckoutStepState,
} from '../../../checkout/components/checkout-progress/checkout-progress';
import { PaymentEligibilityState } from '../../components/payment-eligibility-state/payment-eligibility-state';
import { PaymentExistingState } from '../../components/payment-existing-state/payment-existing-state';
import { PaymentMethodSelector } from '../../components/payment-method-selector/payment-method-selector';
import { PaymentOrderSummary } from '../../components/payment-order-summary/payment-order-summary';
import { PaymentProcessingState } from '../../components/payment-processing-state/payment-processing-state';
import { SupportedPaymentMethod } from '../../data/payment.model';
import { PaymentStore } from '../../data/payment.store';

@Component({
  selector: 'app-payment-page',
  standalone: true,
  imports: [
    RouterLink,
    EmptyState,
    ErrorState,
    Icon,
    Skeleton,
    CheckoutProgress,
    PaymentMethodSelector,
    PaymentOrderSummary,
    PaymentExistingState,
    PaymentEligibilityState,
    PaymentProcessingState,
  ],
  providers: [PaymentStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment.html',
  styleUrl: './payment.scss',
})
export class PaymentPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly store = inject(PaymentStore);

  private submittedLiveOrderId: number | null = null;
  private autoNavTimer: number | null = null;

  protected readonly showProcessingPanel = computed(() => {
    const subState = this.store.submissionState();
    if (subState === 'validating' || subState === 'submitting') {
      return true;
    }
    if (this.store.existingPayment() !== null) {
      return false;
    }
    return (
      subState === 'outcome-unconfirmed' ||
      subState === 'session-ended' ||
      subState === 'reconciliation-required' ||
      this.store.frozenAttempt() !== null
    );
  });

  protected readonly pageTitle = computed(() => {
    const order = this.store.order();
    const gate = this.store.gateState();
    const subState = this.store.submissionState();
    if (!order) {
      return 'Order Payment';
    }
    if (subState === 'validating' || subState === 'submitting') {
      return `Processing Payment — ${order.orderNumber}`;
    }
    if (subState === 'payment-completed') {
      return `Payment Completed — ${order.orderNumber}`;
    }
    if (subState === 'synchronization-pending') {
      return `Payment Recorded — ${order.orderNumber}`;
    }
    if (gate?.kind === 'existing-completed') {
      return `Payment Recorded — ${order.orderNumber}`;
    }
    if (gate && gate.kind !== 'eligible-ready') {
      return `Payment Status — ${order.orderNumber}`;
    }
    return `Complete Payment — ${order.orderNumber}`;
  });

  protected readonly paymentStepState = computed<CheckoutStepState>(() => {
    const subState = this.store.submissionState();
    const gate = this.store.gateState();
    if (subState === 'definitive-failure' || gate?.kind === 'existing-failed') {
      return 'failed';
    }
    if (
      subState === 'outcome-unknown' ||
      subState === 'outcome-unconfirmed' ||
      subState === 'synchronization-pending' ||
      subState === 'reconciliation-required' ||
      gate?.kind === 'existing-unknown' ||
      gate?.kind === 'existing-reconciliation-required'
    ) {
      return 'warning';
    }
    if (subState === 'payment-completed') {
      return 'done';
    }
    return 'current';
  });

  protected readonly returnOrderLink = computed(() => {
    const id = this.store.orderId();
    return id !== null ? ['/checkout/order', id] : ['/cart'];
  });

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.clearAutoNavTimer();
      this.submittedLiveOrderId = null;
      this.store.loadOrderForPayment(params.get('orderId'));
    });

    effect(() => {
      const handoff = this.store.confirmationHandoff();
      const subState = this.store.submissionState();
      const currentOrderId = this.store.orderId();

      untracked(() => {
        if (
          handoff &&
          subState === 'payment-completed' &&
          currentOrderId !== null &&
          this.submittedLiveOrderId === currentOrderId &&
          !this.store.paymentCoordinator.hasAutoNavigatedConfirmation(currentOrderId)
        ) {
          this.store.paymentCoordinator.markAutoNavigatedConfirmation(currentOrderId);
          this.clearAutoNavTimer();
          this.autoNavTimer = window.setTimeout(() => {
            if (
              this.store.submissionState() === 'payment-completed' &&
              this.store.orderId() === currentOrderId
            ) {
              void this.router.navigate(handoff.routeCommands);
            }
          }, 900);
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.clearAutoNavTimer();
    });
  }

  protected onMethodSelected(method: SupportedPaymentMethod): void {
    this.store.selectPaymentMethod(method);
  }

  protected onPayConfirmed(): void {
    this.submittedLiveOrderId = this.store.orderId();
    void this.store.submitSimulatedPayment();
  }

  protected onResumeAttempt(): void {
    this.submittedLiveOrderId = this.store.orderId();
    void this.store.resumeProtectedAttempt();
  }

  private clearAutoNavTimer(): void {
    if (this.autoNavTimer !== null) {
      window.clearTimeout(this.autoNavTimer);
      this.autoNavTimer = null;
    }
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected goToBag(): void {
    void this.router.navigateByUrl('/cart');
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
