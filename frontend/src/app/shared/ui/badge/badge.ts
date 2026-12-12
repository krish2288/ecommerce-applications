import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Icon, IconName } from '../icon/icon';

export type BadgeVariant = 'neutral' | 'success' | 'warning' | 'error' | 'info';
export type BadgeSize = 'sm' | 'md';

const BADGE_ICON_MAP: Readonly<Record<Exclude<BadgeVariant, 'neutral'>, IconName>> = {
  success: 'check-circle',
  warning: 'alert',
  error: 'alert',
  info: 'info',
};

@Component({
  selector: 'app-badge',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './badge.html',
  styleUrl: './badge.scss',
})
export class Badge {
  readonly variant = input<BadgeVariant>('neutral');
  readonly size = input<BadgeSize>('md');
  readonly showIcon = input<boolean>(true);
  readonly prefixLabel = input<string | null>(null);

  protected readonly iconName = computed<IconName | null>(() => {
    const v = this.variant();
    if (!this.showIcon() || v === 'neutral') {
      return null;
    }
    return BADGE_ICON_MAP[v];
  });
}
