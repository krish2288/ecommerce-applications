import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Badge, BadgeVariant } from '../../../shared/ui/badge/badge';
import { Icon, IconName } from '../../../shared/ui/icon/icon';

export type RouteStatusKind = 'upcoming' | 'forbidden' | 'not-found';

export interface RouteStatusData {
  readonly kind?: RouteStatusKind;
  readonly eyebrow?: string;
  readonly title?: string;
  readonly description?: string;
  readonly scheduledPhase?: string;
  readonly primaryActionLabel?: string;
  readonly primaryActionRoute?: string;
}

@Component({
  selector: 'app-route-status',
  standalone: true,
  imports: [RouterLink, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './route-status.html',
  styleUrl: './route-status.scss',
})
export class RouteStatus {
  private readonly route = inject(ActivatedRoute);

  private readonly routeData = toSignal(this.route.data, {
    initialValue: {} as Record<string, unknown>,
  });
  private readonly queryParams = toSignal(this.route.queryParamMap);

  protected readonly kind = computed<RouteStatusKind>(() => {
    const raw = this.routeData()['kind'];
    if (raw === 'forbidden' || raw === 'not-found' || raw === 'upcoming') {
      return raw;
    }
    return 'upcoming';
  });

  protected readonly eyebrow = computed(() => {
    const raw = this.routeData()['eyebrow'];
    return typeof raw === 'string' && raw.trim() ? raw : 'STOREFRONT DESTINATION';
  });

  protected readonly title = computed(() => {
    const raw = this.routeData()['title'];
    if (typeof raw === 'string' && raw.trim()) {
      return raw;
    }
    return this.kind() === 'forbidden'
      ? 'Administrator access required'
      : 'Scheduled feature unavailable';
  });

  protected readonly description = computed(() => {
    const raw = this.routeData()['description'];
    if (typeof raw === 'string' && raw.trim()) {
      return raw;
    }
    return 'This destination is registered in the storefront architecture and will be activated in its dedicated implementation phase.';
  });

  protected readonly scheduledPhase = computed(() => {
    const raw = this.routeData()['scheduledPhase'];
    return typeof raw === 'string' && raw.trim() ? raw : null;
  });

  protected readonly badgeVariant = computed<BadgeVariant>(() => {
    switch (this.kind()) {
      case 'forbidden':
        return 'error';
      case 'not-found':
        return 'warning';
      default:
        return 'neutral';
    }
  });

  protected readonly badgeLabel = computed(() => {
    switch (this.kind()) {
      case 'forbidden':
        return 'Access restricted';
      case 'not-found':
        return 'Route unavailable';
      default:
        return this.scheduledPhase() ?? 'Scheduled phase';
    }
  });

  protected readonly iconName = computed<IconName>(() => {
    switch (this.kind()) {
      case 'forbidden':
      case 'not-found':
        return 'alert';
      default:
        return 'info';
    }
  });

  protected readonly searchQuery = computed(() => {
    const q = this.queryParams()?.get('q')?.trim();
    return q ? q : null;
  });

  protected readonly categoryId = computed(() => {
    const id = this.queryParams()?.get('categoryId')?.trim();
    return id ? id : null;
  });

  protected readonly primaryActionLabel = computed(() => {
    const raw = this.routeData()['primaryActionLabel'];
    return typeof raw === 'string' && raw.trim() ? raw : 'Return to Storefront Home';
  });

  protected readonly primaryActionRoute = computed(() => {
    const raw = this.routeData()['primaryActionRoute'];
    return typeof raw === 'string' && raw.trim() ? raw : '/';
  });
}
