import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AuthStore } from '../../core/auth/auth.store';
import { CartPreviewStore } from '../../features/cart/data/cart-preview.store';
import { CategoryStore } from '../../features/catalog/data/category.store';
import { CartDrawer } from './cart-drawer/cart-drawer';
import { StorefrontFooter } from './footer/storefront-footer';
import { StorefrontHeader } from './header/storefront-header';
import { MobileNavigation } from './mobile-navigation/mobile-navigation';

@Component({
  selector: 'app-storefront-layout',
  standalone: true,
  imports: [
    RouterOutlet,
    StorefrontHeader,
    StorefrontFooter,
    MobileNavigation,
    CartDrawer,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './storefront-layout.html',
  styleUrl: './storefront-layout.scss',
})
export class StorefrontLayout implements OnInit {
  private readonly categoryStore = inject(CategoryStore);
  private readonly cartStore = inject(CartPreviewStore);
  private readonly authStore = inject(AuthStore);

  protected readonly mobileNavOpen = signal(false);
  protected readonly cartDrawerOpen = signal(false);

  ngOnInit(): void {
    this.categoryStore.loadCategories();
  }

  protected openMobileNav(): void {
    this.cartDrawerOpen.set(false);
    this.mobileNavOpen.set(true);
  }

  protected openCartDrawer(): void {
    this.mobileNavOpen.set(false);
    this.cartDrawerOpen.set(true);
    if (this.authStore.isAuthenticated() && !this.cartStore.isLoading()) {
      this.cartStore.refresh();
    }
  }

  protected onMobileNavOpenChange(open: boolean): void {
    if (open) {
      this.cartDrawerOpen.set(false);
    }
    this.mobileNavOpen.set(open);
  }

  protected onCartDrawerOpenChange(open: boolean): void {
    if (open) {
      this.mobileNavOpen.set(false);
    }
    this.cartDrawerOpen.set(open);
  }
}
