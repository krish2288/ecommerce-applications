import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { PaymentHistoryCard } from '../../components/payment-history-card/payment-history-card';
import {
  buildPaymentHistoryQueryParams,
  parsePaymentHistoryQuery,
} from '../../data/payment-history-query.utils';
import { PaymentHistoryStore } from '../../data/payment-history.store';

@Component({
  selector: 'app-payment-history-page',
  standalone: true,
  imports: [
    RouterLink,
    Button,
    EmptyState,
    ErrorState,
    Pagination,
    Skeleton,
    PaymentHistoryCard,
  ],
  providers: [PaymentHistoryStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './payment-history.html',
  styleUrl: './payment-history.scss',
})
export class PaymentHistoryPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly store = inject(PaymentHistoryStore);

  protected readonly skeletonPlaceholders = [1, 2, 3] as const;

  protected readonly paymentCountSummary = computed(() => {
    const state = this.store.loadState();
    const meta = this.store.pageMeta();
    const total = meta.totalElements;
    if (state === 'loading' || state === 'idle' || state === 'error') {
      return null;
    }
    if (total === 0) {
      return '0 payments recorded';
    }
    return total === 1 ? '1 payment (newest first)' : `${total} payments (newest first)`;
  });

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const parsed = parsePaymentHistoryQuery(params);
      if (parsed.needsNormalization) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: buildPaymentHistoryQueryParams(parsed.query),
          replaceUrl: true,
        });
        return;
      }
      this.store.loadPage(parsed.query);
    });

    effect(() => {
      const recoveryPage = this.store.outOfRangeTargetPage();
      untracked(() => {
        if (recoveryPage !== null && recoveryPage >= 0) {
          const current = this.store.query();
          this.store.clearOutOfRangeRedirect();
          void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: buildPaymentHistoryQueryParams({
              page: recoveryPage,
              size: current.size,
            }),
            replaceUrl: true,
          });
        }
      });
    });
  }

  protected onPageChange(nextPage: number): void {
    const current = this.store.query();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: buildPaymentHistoryQueryParams({
        page: nextPage,
        size: current.size,
      }),
    });
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected goToOrders(): void {
    void this.router.navigateByUrl('/account/orders');
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
