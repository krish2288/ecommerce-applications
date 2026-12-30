import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { take } from 'rxjs';
import { parsePositiveId } from '../../../../core/utils/positive-id';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Checkbox } from '../../../../shared/ui/checkbox/checkbox';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { OrderDto } from '../../../orders/data/order.model';
import { AdminOrderDetailPanel } from '../../components/admin-order-detail-panel/admin-order-detail-panel';
import { AdminOrderTable } from '../../components/admin-order-table/admin-order-table';
import {
  ADMIN_ORDER_PAGE_SIZE_OPTIONS,
  AdminOrderLifecycleAction,
  AdminOrderLookupMode,
  AdminOrderQuery,
} from '../../data/admin-order.model';
import { AdminOrderMutationRegistry } from '../../data/admin-order-mutation-registry.service';
import { AdminOrderStore } from '../../data/admin-order.store';
import {
  createDefaultAdminOrderQuery,
  isValidOrderNumberQuery,
  parseAdminOrderQueryParams,
  serializeAdminOrderQueryParams,
} from '../../data/admin-order.utils';

@Component({
  selector: 'app-admin-orders-page',
  standalone: true,
  imports: [
    DatePipe,
    Badge,
    Button,
    Checkbox,
    Drawer,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    Pagination,
    Select,
    Skeleton,
    AdminOrderTable,
    AdminOrderDetailPanel,
  ],
  providers: [AdminOrderStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-orders.html',
  styleUrl: './admin-orders.scss',
})
export class AdminOrdersPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly registry = inject(AdminOrderMutationRegistry);
  protected readonly store = inject(AdminOrderStore);

  private readonly routeQueryParams = toSignal(this.route.queryParams, {
    initialValue: this.route.snapshot.queryParams,
  });

  private readonly routeParams = toSignal(this.route.params, {
    initialValue: this.route.snapshot.params,
  });

  private readonly parsedQuery = computed(() =>
    parseAdminOrderQueryParams(this.routeQueryParams()),
  );
  protected readonly query = computed(() => this.parsedQuery().query);

  protected readonly draftMode = signal<AdminOrderLookupMode>('all');
  protected readonly draftQueryText = signal('');
  protected readonly lookupError = signal<string | null>(null);
  protected readonly acknowledgedCorruptedStorage = signal(false);
  protected readonly mobileDrawerOpen = signal(false);
  protected readonly isDesktopSplit = signal(this.checkDesktopSplit());

  private lastLoadedQueryKey: string | null = null;
  private lastRouteOrderParam: string | null = null;
  private lastAnnouncedNotice: unknown = null;

  protected readonly modeOptions: readonly SelectOption<AdminOrderLookupMode>[] = [
    { label: 'All Orders (Newest First)', value: 'all' },
    { label: 'Lookup by Order Number', value: 'order-number' },
    { label: 'Lookup by Order ID', value: 'order-id' },
    { label: 'Filter by Customer ID', value: 'customer-id' },
  ];

  protected readonly pageSizeOptions: readonly SelectOption<number>[] =
    ADMIN_ORDER_PAGE_SIZE_OPTIONS.map((s) => ({
      label: `${s} per page`,
      value: s,
    }));

  protected readonly unresolvedOrderIds = computed(() => this.registry.blockedOrderIds());

  protected readonly selectedUnresolvedRecord = computed(() => {
    const id = this.store.selectedOrderId();
    return id !== null ? this.registry.getRecordForOrder(id) : null;
  });

  protected readonly hasLookupFilter = computed(() => {
    const q = this.query();
    return q.mode !== 'all' || q.q.trim().length > 0;
  });

  protected readonly lookupPlaceholder = computed(() => {
    switch (this.draftMode()) {
      case 'order-number':
        return 'e.g. ORD-20261214-0001';
      case 'order-id':
        return 'Positive numeric ID (e.g. 42)';
      case 'customer-id':
        return 'Positive customer ID (e.g. 10)';
      default:
        return '';
    }
  });

  constructor() {
    this.setupBreakpointListener();

    effect(() => {
      const parsed = this.parsedQuery();
      const params = this.routeParams();
      const rawRouteOrderId =
        typeof params['orderId'] === 'string' ? params['orderId'] : null;

      untracked(() => {
        if (parsed.needsNormalization) {
          this.navigateWithQuery(parsed.query, true);
          return;
        }

        const queryKey = JSON.stringify(parsed.query);
        this.draftMode.set(parsed.query.mode);
        this.draftQueryText.set(parsed.query.q);
        this.lookupError.set(null);

        if (queryKey !== this.lastLoadedQueryKey) {
          this.lastLoadedQueryKey = queryKey;
          this.lastRouteOrderParam = rawRouteOrderId;
          this.store.loadOrdersAndStats(parsed.query, rawRouteOrderId);
          if (rawRouteOrderId !== null && !this.isDesktopSplit()) {
            this.mobileDrawerOpen.set(true);
          }
          return;
        }

        if (rawRouteOrderId !== this.lastRouteOrderParam) {
          this.lastRouteOrderParam = rawRouteOrderId;
          if (rawRouteOrderId !== null) {
            this.store.inspectOrderById(rawRouteOrderId);
            if (!this.isDesktopSplit()) {
              this.mobileDrawerOpen.set(true);
            }
          } else {
            this.mobileDrawerOpen.set(false);
          }
        }
      });
    });

    effect(() => {
      const recoveryPage = this.store.outOfRangeRecoveryPage();
      if (recoveryPage === null) {
        return;
      }
      untracked(() => {
        const current = this.query();
        if (current.page !== recoveryPage) {
          this.navigateWithQuery({ ...current, page: recoveryPage }, true);
        }
      });
    });

    effect(() => {
      const notice = this.store.mutationNotice();
      if (!notice || notice === this.lastAnnouncedNotice) {
        return;
      }
      this.lastAnnouncedNotice = notice;
      untracked(() => {
        switch (notice.kind) {
          case 'success':
            this.toast.success('Order updated', notice.message);
            break;
          case 'warning':
            this.toast.warning('Verification required', notice.message);
            break;
          case 'error':
            this.toast.error('Order update failed', notice.message);
            break;
          default:
            this.toast.info('Order status', notice.message);
            break;
        }
      });
    });
  }

  protected onModeChange(nextMode: AdminOrderLookupMode | null): void {
    const mode = nextMode ?? 'all';
    this.draftMode.set(mode);
    this.lookupError.set(null);
    if (mode === 'all') {
      this.draftQueryText.set('');
      this.navigateWithQuery(
        {
          mode: 'all',
          q: '',
          page: 0,
          size: this.query().size,
        },
        false,
      );
    }
  }

  protected onApplyLookup(): void {
    const mode = this.draftMode();
    const raw = this.draftQueryText().trim();

    if (mode === 'all') {
      this.lookupError.set(null);
      this.navigateWithQuery(
        { mode: 'all', q: '', page: 0, size: this.query().size },
        false,
      );
      return;
    }

    if (mode === 'order-number' && !isValidOrderNumberQuery(raw)) {
      this.lookupError.set('Enter a valid order number using letters, numbers, or hyphens.');
      return;
    }

    if ((mode === 'order-id' || mode === 'customer-id') && parsePositiveId(raw) === null) {
      this.lookupError.set(
        mode === 'order-id'
          ? 'Enter a valid positive integer Order ID.'
          : 'Enter a valid positive integer Customer ID.',
      );
      return;
    }

    this.lookupError.set(null);
    this.navigateWithQuery(
      { mode, q: raw, page: 0, size: this.query().size },
      false,
    );
  }

  protected onResetLookup(): void {
    this.draftMode.set('all');
    this.draftQueryText.set('');
    this.lookupError.set(null);
    this.navigateWithQuery(createDefaultAdminOrderQuery(), false);
  }

  protected onPageSizeChange(nextSize: number | null): void {
    if (nextSize === null || !Number.isSafeInteger(nextSize)) {
      return;
    }
    this.navigateWithQuery(
      {
        ...this.query(),
        page: 0,
        size: nextSize,
      },
      false,
    );
  }

  protected onPageChange(nextPage: number): void {
    this.navigateWithQuery(
      {
        ...this.query(),
        page: nextPage,
      },
      false,
    );
  }

  protected onRefresh(): void {
    const currentId = this.store.selectedOrderId();
    this.lastLoadedQueryKey = null;
    this.store.loadOrdersAndStats(this.query(), currentId);
  }

  protected onInspectOrder(order: OrderDto): void {
    this.store.selectOrderFromList(order);
    this.store.inspectOrderById(order.id);
    if (!this.isDesktopSplit()) {
      this.mobileDrawerOpen.set(true);
    }
  }

  protected closeMobileDrawer(): void {
    this.mobileDrawerOpen.set(false);
    if (this.route.snapshot.params['orderId']) {
      void this.router.navigate(['/admin/orders'], {
        queryParams: serializeAdminOrderQueryParams(this.query()),
      });
    }
  }

  protected onTransitionRequested(event: {
    readonly order: OrderDto;
    readonly action: AdminOrderLifecycleAction;
  }): void {
    this.confirmDialog
      .confirm({
        title: event.action.confirmationTitle,
        message: event.action.confirmationMessage,
        variant: event.action.kind === 'cancel' ? 'destructive' : 'standard',
        confirmLabel: event.action.confirmLabel,
        cancelLabel: 'Keep Current State',
      })
      .pipe(take(1))
      .subscribe((confirmed) => {
        if (!confirmed) {
          return;
        }
        this.store.executeLifecycleTransition(event.order, event.action);
      });
  }

  protected onVerifyUnresolved(orderId: number): void {
    this.store.verifyUnresolvedOrder(orderId);
  }

  protected onAcknowledgeCorruptedStorage(): void {
    if (!this.acknowledgedCorruptedStorage()) {
      return;
    }
    this.store.acknowledgeCorruptedStorage();
    this.acknowledgedCorruptedStorage.set(false);
  }

  private navigateWithQuery(query: AdminOrderQuery, replaceUrl: boolean): void {
    const commands = this.route.snapshot.params['orderId']
      ? ['/admin/orders', this.route.snapshot.params['orderId']]
      : ['/admin/orders'];
    void this.router.navigate(commands, {
      queryParams: serializeAdminOrderQueryParams(query),
      replaceUrl,
    });
  }

  private checkDesktopSplit(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 1180px)').matches;
  }

  private setupBreakpointListener(): void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(min-width: 1180px)');
    this.isDesktopSplit.set(mq.matches);
    const handler = (event: MediaQueryListEvent) => {
      this.isDesktopSplit.set(event.matches);
      if (event.matches) {
        this.mobileDrawerOpen.set(false);
      }
    };
    mq.addEventListener('change', handler);
    this.destroyRef.onDestroy(() => {
      mq.removeEventListener('change', handler);
    });
  }
}
