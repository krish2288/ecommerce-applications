import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AuthStore } from '../../core/auth/auth.store';
import { StorefrontOverlayService } from '../../core/services/storefront-overlay.service';
import { CartStore } from '../../features/cart/data/cart.store';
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
  private readonly cartStore = inject(CartStore);
  private readonly authStore = inject(AuthStore);
  private readonly overlayService = inject(StorefrontOverlayService);

  protected readonly mobileNavOpen = this.overlayService.mobileNavOpen;
  protected readonly cartDrawerOpen = this.overlayService.cartDrawerOpen;

  ngOnInit(): void {
    this.categoryStore.loadCategories();
  }

  protected openMobileNav(): void {
    this.overlayService.openMobileNav();
  }

  protected openCartDrawer(): void {
    this.overlayService.openCartDrawer();
    if (this.authStore.isAuthenticated() && !this.cartStore.isLoading()) {
      this.cartStore.refresh({ silentIfLoaded: true });
    }
  }

  protected onMobileNavOpenChange(open: boolean): void {
    this.overlayService.setMobileNavOpen(open);
  }

  protected onCartDrawerOpenChange(open: boolean): void {
    this.overlayService.setCartDrawerOpen(open);
  }
}
