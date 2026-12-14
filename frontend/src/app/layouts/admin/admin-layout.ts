import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { BrandLogo } from '../../shared/branding/brand-logo/brand-logo';
import { Breadcrumb, BreadcrumbItem } from '../../shared/ui/breadcrumb/breadcrumb';
import { Drawer } from '../../shared/ui/drawer/drawer';
import { Icon } from '../../shared/ui/icon/icon';
import { ToastService } from '../../shared/ui/toast/toast.service';
import { AdminNav, AdminNavGroup, AdminNavItem } from './admin-nav/admin-nav';

export type { AdminNavItem };

export const ADMIN_NAVIGATION_ITEMS: readonly AdminNavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    route: '/admin/overview',
    icon: 'grid',
    section: 'OPERATIONS OVERVIEW',
  },
  {
    id: 'products',
    label: 'Products',
    route: '/admin/products',
    icon: 'package',
    section: 'COMMERCE MANAGEMENT',
  },
  {
    id: 'categories',
    label: 'Categories',
    route: '/admin/categories',
    icon: 'tag',
    section: 'COMMERCE MANAGEMENT',
    scheduledPhase: '9.12.3',
  },
  {
    id: 'inventory',
    label: 'Inventory',
    route: '/admin/inventory',
    icon: 'layers',
    section: 'COMMERCE MANAGEMENT',
    scheduledPhase: '9.13',
  },
  {
    id: 'orders',
    label: 'Orders',
    route: '/admin/orders',
    icon: 'cart',
    section: 'COMMERCE MANAGEMENT',
    scheduledPhase: '9.13',
  },
  {
    id: 'payments',
    label: 'Payments',
    route: '/admin/payments',
    icon: 'credit-card',
    section: 'FINANCIAL & DELIVERY',
    scheduledPhase: '9.14',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    route: '/admin/notifications',
    icon: 'bell',
    section: 'FINANCIAL & DELIVERY',
    scheduledPhase: '9.14',
  },
];

@Component({
  selector: 'app-admin-layout',
  standalone: true,
  imports: [RouterOutlet, RouterLink, BrandLogo, Breadcrumb, Drawer, Icon, AdminNav],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-layout.html',
  styleUrl: './admin-layout.scss',
})
export class AdminLayout {
  protected readonly authStore = inject(AuthStore);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  protected readonly drawerOpen = signal(false);
  protected readonly navGroups = computed<readonly AdminNavGroup[]>(() => {
    const order: readonly AdminNavItem['section'][] = [
      'OPERATIONS OVERVIEW',
      'COMMERCE MANAGEMENT',
      'FINANCIAL & DELIVERY',
    ];
    return order.map((heading) => ({
      heading,
      items: ADMIN_NAVIGATION_ITEMS.filter((item) => item.section === heading),
    }));
  });

  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map(() => this.router.url),
      startWith(this.router.url),
    ),
    { initialValue: this.router.url },
  );

  protected readonly currentPath = computed(() =>
    this.currentUrl().split('?')[0].split('#')[0],
  );

  protected readonly activeNavItem = computed(
    () =>
      ADMIN_NAVIGATION_ITEMS.find((item) => this.currentPath().startsWith(item.route)) ??
      ADMIN_NAVIGATION_ITEMS[0],
  );

  protected readonly sectionTitle = computed(() => {
    const item = this.activeNavItem();
    if (item.id === 'overview') {
      return 'Operations Console';
    }
    return item.scheduledPhase ? `${item.label} (Scheduled)` : item.label;
  });

  protected readonly breadcrumbs = computed<readonly BreadcrumbItem[]>(() => {
    const active = this.activeNavItem();
    if (active.id === 'overview') {
      return [
        { label: 'BREVIK Admin', route: '/admin/overview' },
        { label: 'Overview' },
      ];
    }
    return [
      { label: 'BREVIK Admin', route: '/admin/overview' },
      { label: active.label },
    ];
  });

  protected readonly adminIdentity = computed(() => {
    const user = this.authStore.user();
    const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
    return {
      name: fullName || 'Administrator',
      email: user?.email ?? '',
      initials: (fullName || 'AD')
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0).toUpperCase())
        .join(''),
    };
  });

  constructor() {
    effect(() => {
      if (!this.authStore.isAuthenticated() || !this.authStore.isAdmin()) {
        this.drawerOpen.set(false);
      }
    });
  }

  protected openDrawer(): void {
    this.drawerOpen.set(true);
  }

  protected closeDrawer(): void {
    this.drawerOpen.set(false);
  }

  protected onSignOut(): void {
    this.drawerOpen.set(false);
    this.authService.logout();
    this.toast.info('Signed out', 'Your administrative session has been closed.');
    void this.router.navigate(['/']);
  }
}
