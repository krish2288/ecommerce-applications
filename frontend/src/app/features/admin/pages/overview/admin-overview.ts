import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge, BadgeVariant } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { AdminMetricStatus } from '../../data/admin-overview.model';
import { AdminOverviewStore } from '../../data/admin-overview.store';

@Component({
  selector: 'app-admin-overview-page',
  standalone: true,
  imports: [DatePipe, RouterLink, Badge, Button, Icon, Skeleton],
  providers: [AdminOverviewStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-overview.html',
  styleUrl: './admin-overview.scss',
})
export class AdminOverviewPage implements OnInit {
  protected readonly store = inject(AdminOverviewStore);

  ngOnInit(): void {
    this.store.loadOverview();
  }

  protected onRefresh(): void {
    this.store.loadOverview();
  }

  protected slotStateLabel(status: AdminMetricStatus): string {
    switch (status) {
      case 'loaded':
        return 'Verified';
      case 'stale':
        return 'Stale';
      case 'unavailable':
        return 'Unavailable';
      case 'malformed':
        return 'Malformed';
      case 'unauthorized':
        return 'Forbidden';
      case 'loading':
        return 'Loading';
      default:
        return 'Idle';
    }
  }

  protected slotBadgeVariant(status: AdminMetricStatus): BadgeVariant {
    switch (status) {
      case 'loaded':
        return 'success';
      case 'stale':
        return 'warning';
      case 'unavailable':
      case 'malformed':
      case 'unauthorized':
        return 'error';
      default:
        return 'neutral';
    }
  }

  protected isErrorStatus(status: AdminMetricStatus): boolean {
    return status === 'unavailable' || status === 'malformed' || status === 'unauthorized';
  }

  protected catalogPanelStatus(
    prodStatus: AdminMetricStatus,
    catStatus: AdminMetricStatus,
  ): AdminMetricStatus {
    if (prodStatus === 'unauthorized' || catStatus === 'unauthorized') {
      return 'unauthorized';
    }
    if (prodStatus === 'malformed' || catStatus === 'malformed') {
      return 'malformed';
    }
    if (prodStatus === 'unavailable' || catStatus === 'unavailable') {
      return 'unavailable';
    }
    if (prodStatus === 'stale' || catStatus === 'stale') {
      return 'stale';
    }
    if (prodStatus === 'loaded' && catStatus === 'loaded') {
      return 'loaded';
    }
    return prodStatus === 'loading' || catStatus === 'loading' ? 'loading' : 'idle';
  }
}
