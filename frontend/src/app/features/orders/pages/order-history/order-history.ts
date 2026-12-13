import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { OrderHistoryCard } from '../../components/order-history-card/order-history-card';
import { OrderHistoryEmpty } from '../../components/order-history-empty/order-history-empty';
import { OrderHistoryStore } from '../../data/order-history.store';
import {
  buildOrderHistoryQueryParams,
  parseOrderHistoryQuery,
} from '../../data/order-history-query.utils';

@Component({
  selector: 'app-order-history-page',
  standalone: true,
  imports: [
    Button,
    EmptyState,
    ErrorState,
    Pagination,
    Skeleton,
    OrderHistoryCard,
    OrderHistoryEmpty,
  ],
  providers: [OrderHistoryStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './order-history.html',
  styleUrl: './order-history.scss',
})
export class OrderHistoryPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly store = inject(OrderHistoryStore);

  protected readonly skeletonPlaceholders = [1, 2, 3] as const;

  protected readonly orderCountSummary = computed(() => {
    const state = this.store.loadState();
    const meta = this.store.pageMeta();
    const total = meta.totalElements;
    if (state === 'loading' || state === 'idle' || state === 'error') {
      return null;
    }
    if (total === 0) {
      return '0 orders recorded';
    }
    return total === 1 ? '1 order (newest first)' : `${total} orders (newest first)`;
  });

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const parsed = parseOrderHistoryQuery(params);
      if (parsed.needsNormalization) {
        void this.router.navigate([], {
          relativeTo: this.route,
          queryParams: buildOrderHistoryQueryParams(parsed.query),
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
            queryParams: buildOrderHistoryQueryParams({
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
      queryParams: buildOrderHistoryQueryParams({
        page: nextPage,
        size: current.size,
      }),
    });
  }

  protected onRefresh(): void {
    this.store.refresh();
  }

  protected goToCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
