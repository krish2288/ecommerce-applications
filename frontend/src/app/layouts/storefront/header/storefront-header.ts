import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { CartStore } from '../../../features/cart/data/cart.store';
import { NotificationIndicatorStore } from '../../../features/notifications/data/notification-indicator.store';
import { BrandLogo } from '../../../shared/branding/brand-logo/brand-logo';
import { Dropdown, DropdownActionItem, DropdownItem } from '../../../shared/ui/dropdown/dropdown';
import { Icon } from '../../../shared/ui/icon/icon';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { CategoryMenu } from '../category-menu/category-menu';
import { SearchBar } from '../search-bar/search-bar';

type AccountMenuAction = 'overview' | 'orders' | 'profile' | 'notifications' | 'admin' | 'logout';

@Component({
  selector: 'app-storefront-header',
  standalone: true,
  imports: [RouterLink, BrandLogo, Icon, Dropdown, CategoryMenu, SearchBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './storefront-header.html',
  styleUrl: './storefront-header.scss',
})
export class StorefrontHeader {
  protected readonly authStore = inject(AuthStore);
  private readonly authService = inject(AuthService);
  protected readonly notificationStore = inject(NotificationIndicatorStore);
  protected readonly cartStore = inject(CartStore);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  readonly mobileNavOpen = input<boolean>(false);
  readonly cartDrawerOpen = input<boolean>(false);

  readonly mobileNavRequested = output<void>();
  readonly cartDrawerRequested = output<void>();

  protected readonly accountDisplayName = computed(() => {
    const user = this.authStore.user();
    if (!user) {
      return 'Account';
    }
    const first = user.firstName?.trim();
    return first ? first : user.email;
  });

  protected readonly accountItems = computed<readonly DropdownItem<AccountMenuAction>[]>(() => {
    const items: DropdownItem<AccountMenuAction>[] = [
      { id: 'overview', label: 'My Account', icon: 'user', value: 'overview' },
      { id: 'orders', label: 'My Orders', icon: 'cart', value: 'orders' },
      { id: 'profile', label: 'My Profile', icon: 'user', value: 'profile' },
      {
        id: 'notifications',
        label: 'Notifications',
        icon: 'bell',
        value: 'notifications',
      },
    ];

    if (this.authStore.isAdmin()) {
      items.push({
        id: 'admin',
        label: 'Admin Workspace',
        icon: 'filter',
        value: 'admin',
      });
    }

    items.push(
      { kind: 'separator', id: 'sep-logout' },
      {
        id: 'logout',
        label: 'Sign Out',
        icon: 'logout',
        destructive: true,
        value: 'logout',
      },
    );

    return items;
  });

  protected readonly unreadBadgeText = computed(() => {
    const count = this.notificationStore.unreadCount();
    if (count === null || count <= 0) {
      return null;
    }
    return count > 99 ? '99+' : String(count);
  });

  protected readonly notificationAriaLabel = computed(() => {
    if (this.notificationStore.hasError()) {
      return 'Notifications, status unavailable';
    }
    const count = this.notificationStore.unreadCount();
    if (count === null) {
      return 'Notifications';
    }
    return count === 1 ? 'Notifications, 1 unread' : `Notifications, ${count} unread`;
  });

  protected readonly bagBadgeText = computed(() => {
    if (!this.authStore.isAuthenticated()) {
      return null;
    }
    const count = this.cartStore.totalItems();
    if (count === null || count <= 0) {
      return null;
    }
    return count > 99 ? '99+' : String(count);
  });

  protected readonly bagAriaLabel = computed(() => {
    if (!this.authStore.isAuthenticated()) {
      return 'Shopping bag, sign in to view';
    }
    if (this.cartStore.hasError()) {
      return 'Shopping bag, unable to load item count';
    }
    const count = this.cartStore.totalItems();
    if (count === null) {
      return 'Shopping bag';
    }
    return count === 1 ? 'Shopping bag, 1 item' : `Shopping bag, ${count} items`;
  });

  protected handleAccountAction(item: DropdownActionItem<AccountMenuAction>): void {
    switch (item.value) {
      case 'overview':
        void this.router.navigate(['/account']);
        break;
      case 'orders':
        void this.router.navigate(['/account/orders']);
        break;
      case 'profile':
        void this.router.navigate(['/account/profile']);
        break;
      case 'notifications':
        void this.router.navigate(['/account/notifications']);
        break;
      case 'admin':
        void this.router.navigate(['/admin']);
        break;
      case 'logout':
        this.authService.logout();
        this.toast.info('Signed out', 'Your session has been closed.');
        void this.router.navigate(['/']);
        break;
    }
  }
}
