import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon, IconName } from '../../../../shared/ui/icon/icon';

export interface AccountNavDestination {
  readonly id: 'orders' | 'profile' | 'payments' | 'notifications';
  readonly label: string;
  readonly route: string;
  readonly icon: IconName;
  readonly statusTag?: string;
}

const ACCOUNT_DESTINATIONS: readonly AccountNavDestination[] = [
  {
    id: 'orders',
    label: 'My Orders',
    route: '/account/orders',
    icon: 'cart',
  },
  {
    id: 'profile',
    label: 'Profile',
    route: '/account/profile',
    icon: 'user',
  },
  {
    id: 'payments',
    label: 'Payments',
    route: '/account/payments',
    icon: 'credit-card',
    statusTag: 'Soon',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    route: '/account/notifications',
    icon: 'bell',
    statusTag: 'Soon',
  },
] as const;

@Component({
  selector: 'app-account-navigation',
  standalone: true,
  imports: [RouterLink, Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-navigation.html',
  styleUrl: './account-navigation.scss',
})
export class AccountNavigation {
  readonly isAdmin = input<boolean>(false);
  readonly activePath = input<string>('/account/orders');
  readonly signOutRequested = output<void>();

  protected readonly destinations = ACCOUNT_DESTINATIONS;

  protected isActive(route: string): boolean {
    const path = this.activePath();
    return path === route || path.startsWith(`${route}/`);
  }
}
