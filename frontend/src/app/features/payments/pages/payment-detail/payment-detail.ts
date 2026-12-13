import { CurrencyPipe, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { describeOrderLifecycleForHistory } from '../../../orders/data/order-history-status.utils';
import { PaymentDetailHeader } from '../../components/payment-detail-header/payment-detail-header';
import { PaymentRefundsList } from '../../components/payment-refunds-list/payment-refunds-list';
import { PaymentTransactionsList } from '../../components/payment-transactions-list/payment-transactions-list';
import { PaymentDetailStore } from '../../data/payment-detail.store';
import { parseReturnPaymentsQuery } from '../../data/payment-history-query.utils';
import { PaymentHistoryQuery } from '../../data/payment-history.model';

@Component({
  selector: 'app-payment-detail-page',
  standalone: true,
  imports: [
    CurrencyPipe,
    DatePipe,
    RouterLink,
    Badge,
    EmptyState,
    ErrorState,
    Icon,
    Skeleton,
    PaymentDetailHeader,
    PaymentTransactionsList,
    PaymentRefundsList,
  ],
  providers: [PaymentDetailStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-detail.html',
  styleUrl: './payment-detail.scss',
})
export class PaymentDetailPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly store = inject(PaymentDetailStore);

  protected readonly returnPaymentsQuery = signal<PaymentHistoryQuery | null>(
    parseReturnPaymentsQuery(
      this.router.currentNavigation()?.extras.state ?? globalThis.history?.state,
    ),
  );

  protected readonly orderLifecycleBadge = computed(() => {
    const ord = this.store.orderContext()?.status === 'verified' ? this.store.orderContext()?.order : null;
    return ord ? describeOrderLifecycleForHistory(ord) : null;
  });

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.returnPaymentsQuery.set(
        parseReturnPaymentsQuery(
          this.router.currentNavigation()?.extras.state ?? globalThis.history?.state,
        ),
      );
      this.store.loadPayment(params.get('id'));
    });
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected goToPayments(): void {
    const query = this.returnPaymentsQuery();
    void this.router.navigate(
      ['/account/payments'],
      query ? { queryParams: { page: query.page, size: query.size } } : undefined,
    );
  }
}
