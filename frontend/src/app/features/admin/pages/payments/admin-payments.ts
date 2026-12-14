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
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Pagination } from '../../../../shared/ui/pagination/pagination';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { parseStrictPaymentId } from '../../../payments/data/payment-ledger.utils';
import { KnownPaymentRecordStatus, PaymentDto } from '../../../payments/data/payment.model';
import { AdminPaymentDetailPanel } from '../../components/admin-payment-detail-panel/admin-payment-detail-panel';
import {
  AdminPaymentRefundDrawer,
  RefundDrawerSubmitPayload,
} from '../../components/admin-payment-refund-drawer/admin-payment-refund-drawer';
import { AdminPaymentTable } from '../../components/admin-payment-table/admin-payment-table';
import {
  ADMIN_PAYMENT_PAGE_SIZE_OPTIONS,
  AdminPaymentLookupMode,
  AdminPaymentQuery,
  AdminRefundMode,
} from '../../data/admin-payment.model';
import { AdminPaymentStore } from '../../data/admin-payment.store';
import {
  createDefaultAdminPaymentQuery,
  parseAdminPaymentQueryParams,
  parseAdminPaymentStatus,
  serializeAdminPaymentQueryParams,
} from '../../data/admin-payment.utils';

@Component({
  selector: 'app-admin-payments-page',
  standalone: true,
  imports: [
    DatePipe,
    Badge,
    Button,
    Drawer,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    Pagination,
    Select,
    Skeleton,
    AdminPaymentTable,
    AdminPaymentDetailPanel,
    AdminPaymentRefundDrawer,
  ],
  providers: [AdminPaymentStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-payments.html',
  styleUrl: './admin-payments.scss',
})
export class AdminPaymentsPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly store = inject(AdminPaymentStore);

  private readonly routeQueryParams = toSignal(this.route.queryParams, {
    initialValue: this.route.snapshot.queryParams,
  });

  private readonly routeParams = toSignal(this.route.params, {
    initialValue: this.route.snapshot.params,
  });

  private readonly parsedQuery = computed(() =>
    parseAdminPaymentQueryParams(this.routeQueryParams()),
  );
  protected readonly query = computed(() => this.parsedQuery().query);

  protected readonly draftMode = signal<AdminPaymentLookupMode>('all');
  protected readonly draftStatus = signal<KnownPaymentRecordStatus>('COMPLETED');
  protected readonly draftQueryText = signal('');
  protected readonly lookupError = signal<string | null>(null);
  protected readonly mobileDrawerOpen = signal(false);
  protected readonly isDesktopSplit = signal(this.checkDesktopSplit());
  protected readonly refundDrawerOpen = signal(false);
  protected readonly refundDrawerMode = signal<AdminRefundMode>('partial');
  protected readonly refundDrawerServerError = signal<string | null>(null);

  private lastLoadedQueryKey: string | null = null;
  private lastRoutePaymentParam: string | null = null;

  protected readonly modeOptions: readonly SelectOption<AdminPaymentLookupMode>[] = [
    { label: 'All Payments (Newest First)', value: 'all' },
    { label: 'Filter by Status', value: 'status' },
    { label: 'Lookup by Payment ID', value: 'payment-id' },
    { label: 'Lookup by Order ID', value: 'order-id' },
    { label: 'Filter by Customer ID', value: 'customer-id' },
  ];

  protected readonly statusOptions: readonly SelectOption<KnownPaymentRecordStatus>[] = [
    { label: 'Completed (Settled)', value: 'COMPLETED' },
    { label: 'Initiated (Attempted)', value: 'INITIATED' },
    { label: 'Pending', value: 'PENDING' },
    { label: 'Processing', value: 'PROCESSING' },
    { label: 'Failed (Not Settled)', value: 'FAILED' },
    { label: 'Unknown (Outcome Unconfirmed)', value: 'UNKNOWN' },
    { label: 'Refund Pending', value: 'REFUND_PENDING' },
    { label: 'Partially Refunded', value: 'PARTIALLY_REFUNDED' },
    { label: 'Fully Refunded', value: 'REFUNDED' },
    { label: 'Refund Failed', value: 'REFUND_FAILED' },
  ];

  protected readonly pageSizeOptions: readonly SelectOption<number>[] =
    ADMIN_PAYMENT_PAGE_SIZE_OPTIONS.map((s) => ({
      label: `${s} per page`,
      value: s,
    }));

  protected readonly hasLookupFilter = computed(() => {
    const q = this.query();
    return q.mode !== 'all' || q.status !== null || q.q.trim().length > 0;
  });

  protected readonly lookupPlaceholder = computed(() => {
    switch (this.draftMode()) {
      case 'payment-id':
        return 'Positive numeric Payment ID (e.g. 50)';
      case 'order-id':
        return 'Positive numeric Order ID (e.g. 91)';
      case 'customer-id':
        return 'Positive numeric Customer ID (e.g. 10)';
      default:
        return '';
    }
  });

  protected readonly drawerTitle = computed(() => {
    const pay = this.store.detailPayment();
    if (pay) {
      return `Payment ${pay.paymentReference}`;
    }
    const id = this.store.selectedPaymentId();
    return id !== null ? `Payment #${id}` : 'Payment Inspection';
  });

  protected readonly liveAnnouncement = computed(() => {
    if (this.store.listStatus() === 'loading') {
      return 'Loading payment records.';
    }
    if (this.store.listStatus() === 'loaded') {
      return `Loaded ${this.store.payments().length} of ${this.store.totalElements()} payments.`;
    }
    if (this.store.listStatus() === 'error' || this.store.listStatus() === 'malformed') {
      return this.store.listError() ?? 'Unable to load payment records.';
    }
    return '';
  });

  constructor() {
    this.setupBreakpointListener();

    effect(() => {
      const parsed = this.parsedQuery();
      const params = this.routeParams();
      const rawRoutePaymentId =
        typeof params['paymentId'] === 'string' ? params['paymentId'] : null;

      untracked(() => {
        if (parsed.needsNormalization) {
          this.navigateWithQuery(parsed.query, true);
          return;
        }

        const queryKey = JSON.stringify(parsed.query);
        this.draftMode.set(parsed.query.mode);
        if (parsed.query.status) {
          this.draftStatus.set(parsed.query.status);
        }
        this.draftQueryText.set(parsed.query.q);
        this.lookupError.set(null);

        if (queryKey !== this.lastLoadedQueryKey) {
          this.lastLoadedQueryKey = queryKey;
          this.lastRoutePaymentParam = rawRoutePaymentId;
          this.store.loadPaymentsAndStats(parsed.query, rawRoutePaymentId);
          if (rawRoutePaymentId !== null && !this.isDesktopSplit()) {
            this.mobileDrawerOpen.set(true);
          }
          return;
        }

        if (rawRoutePaymentId !== this.lastRoutePaymentParam) {
          this.lastRoutePaymentParam = rawRoutePaymentId;
          if (rawRoutePaymentId !== null) {
            this.store.inspectPaymentById(rawRoutePaymentId);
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
  }

  protected onModeChange(nextMode: AdminPaymentLookupMode | null): void {
    const mode = nextMode ?? 'all';
    this.draftMode.set(mode);
    this.lookupError.set(null);
    if (mode === 'all') {
      this.draftQueryText.set('');
      this.navigateWithQuery(
        {
          mode: 'all',
          status: null,
          q: '',
          page: 0,
          size: this.query().size,
        },
        false,
      );
      return;
    }
    if (mode === 'status') {
      this.draftQueryText.set('');
      this.navigateWithQuery(
        {
          mode: 'status',
          status: this.draftStatus(),
          q: '',
          page: 0,
          size: this.query().size,
        },
        false,
      );
    }
  }

  protected onStatusFilterChange(rawStatus: string | null): void {
    const parsed = parseAdminPaymentStatus(rawStatus);
    if (!parsed) {
      return;
    }
    this.draftStatus.set(parsed);
    this.lookupError.set(null);
    if (this.draftMode() === 'status') {
      this.navigateWithQuery(
        {
          mode: 'status',
          status: parsed,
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
    if (mode === 'all') {
      this.lookupError.set(null);
      this.navigateWithQuery(
        { mode: 'all', status: null, q: '', page: 0, size: this.query().size },
        false,
      );
      return;
    }

    if (mode === 'status') {
      this.lookupError.set(null);
      this.navigateWithQuery(
        {
          mode: 'status',
          status: this.draftStatus(),
          q: '',
          page: 0,
          size: this.query().size,
        },
        false,
      );
      return;
    }

    const raw = this.draftQueryText().trim();
    const parsedId = parseStrictPaymentId(raw);
    if (parsedId === null) {
      const targetLabel =
        mode === 'payment-id'
          ? 'Payment ID'
          : mode === 'order-id'
            ? 'Order ID'
            : 'Customer ID';
      this.lookupError.set(`Enter a valid positive integer ${targetLabel}.`);
      return;
    }

    this.lookupError.set(null);
    this.navigateWithQuery(
      {
        mode,
        status: null,
        q: String(parsedId),
        page: 0,
        size: this.query().size,
      },
      false,
    );
  }

  protected onResetLookup(): void {
    this.draftMode.set('all');
    this.draftQueryText.set('');
    this.lookupError.set(null);
    this.navigateWithQuery(createDefaultAdminPaymentQuery(), false);
  }

  protected onPageSizeChange(nextSize: number | null): void {
    if (nextSize === null || !Number.isSafeInteger(nextSize)) {
      return;
    }
    this.navigateWithQuery(
      {
        ...this.query(),
        page: 0,
        size: nextSize as AdminPaymentQuery['size'],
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
    const currentId = this.store.selectedPaymentId();
    this.lastLoadedQueryKey = null;
    this.store.loadPaymentsAndStats(this.query(), currentId);
  }

  protected onInspectPayment(payment: PaymentDto): void {
    this.store.selectPaymentFromList(payment);
    this.store.inspectPaymentById(payment.id);
    if (!this.isDesktopSplit()) {
      this.mobileDrawerOpen.set(true);
    }
  }

  protected closeMobileDrawer(): void {
    this.mobileDrawerOpen.set(false);
    if (this.route.snapshot.params['paymentId']) {
      void this.router.navigate(['/admin/payments'], {
        queryParams: serializeAdminPaymentQueryParams(this.query()),
      });
    }
  }

  protected retryDetail(paymentId: number): void {
    this.store.inspectPaymentById(paymentId);
  }

  protected openRefundDrawer(payment: PaymentDto, mode: AdminRefundMode): void {
    if (this.store.selectedPaymentId() !== payment.id) {
      return;
    }
    this.refundDrawerServerError.set(null);
    this.refundDrawerMode.set(mode);
    this.refundDrawerOpen.set(true);
  }

  protected closeRefundDrawer(): void {
    if (this.store.isMutating()) {
      return;
    }
    this.refundDrawerOpen.set(false);
    this.refundDrawerServerError.set(null);
  }

  protected onSubmitRefund(payload: RefundDrawerSubmitPayload): void {
    this.refundDrawerServerError.set(null);
    this.store.submitRefund(payload, (result) => {
      if (!result.accepted) {
        this.refundDrawerServerError.set(result.message);
        return;
      }
      if (result.outcome === 'rejected' && result.httpStatus === 400) {
        this.refundDrawerServerError.set(result.message);
        return;
      }
      this.refundDrawerOpen.set(false);
      this.refundDrawerServerError.set(null);
    });
  }

  private navigateWithQuery(nextQuery: AdminPaymentQuery, replaceUrl: boolean): void {
    const rawId = this.route.snapshot.params['paymentId'];
    const commands =
      typeof rawId === 'string' && rawId.trim().length > 0
        ? ['/admin/payments', rawId]
        : ['/admin/payments'];

    void this.router.navigate(commands, {
      queryParams: serializeAdminPaymentQueryParams(nextQuery),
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
    const mql = window.matchMedia('(min-width: 1180px)');
    this.isDesktopSplit.set(mql.matches);
    const handler = (ev: MediaQueryListEvent) => {
      this.isDesktopSplit.set(ev.matches);
      if (ev.matches) {
        this.mobileDrawerOpen.set(false);
      }
    };
    mql.addEventListener('change', handler);
    this.destroyRef.onDestroy(() => mql.removeEventListener('change', handler));
  }
}
