import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { CategoryStore } from '../../../features/catalog/data/category.store';
import { NotificationIndicatorStore } from '../../../features/notifications/data/notification-indicator.store';
import { BrandLogo } from '../../../shared/branding/brand-logo/brand-logo';
import { Badge } from '../../../shared/ui/badge/badge';
import { Button } from '../../../shared/ui/button/button';
import { Drawer } from '../../../shared/ui/drawer/drawer';
import { Icon } from '../../../shared/ui/icon/icon';
import { Skeleton } from '../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../shared/ui/toast/toast.service';
import { SearchBar } from '../search-bar/search-bar';

@Component({
  selector: 'app-mobile-navigation',
  standalone: true,
  imports: [RouterLink, Drawer, BrandLogo, SearchBar, Button, Icon, Badge, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './mobile-navigation.html',
  styleUrl: './mobile-navigation.scss',
})
export class MobileNavigation {
  protected readonly authStore = inject(AuthStore);
  private readonly authService = inject(AuthService);
  protected readonly categoryStore = inject(CategoryStore);
  protected readonly notificationStore = inject(NotificationIndicatorStore);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  readonly open = input<boolean>(false);
  readonly openChange = output<boolean>();

  protected readonly skeletonPlaceholders = [1, 2, 3, 4] as const;

  protected closeDrawer(): void {
    this.openChange.emit(false);
  }

  protected retryCategories(): void {
    this.categoryStore.loadCategories(true);
  }

  protected signOut(): void {
    this.authService.logout();
    this.closeDrawer();
    this.toast.info('Signed out', 'Your session has been closed.');
    void this.router.navigate(['/']);
  }
}
