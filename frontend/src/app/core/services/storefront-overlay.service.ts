import { Injectable, signal } from '@angular/core';

/**
 * Coordinates mutually exclusive storefront overlays (mobile navigation & shopping bag drawer)
 * across layout controls and feature pages such as ProductDetailsPage.
 */
@Injectable({ providedIn: 'root' })
export class StorefrontOverlayService {
  private readonly _mobileNavOpen = signal(false);
  private readonly _cartDrawerOpen = signal(false);

  readonly mobileNavOpen = this._mobileNavOpen.asReadonly();
  readonly cartDrawerOpen = this._cartDrawerOpen.asReadonly();

  openMobileNav(): void {
    this._cartDrawerOpen.set(false);
    this._mobileNavOpen.set(true);
  }

  openCartDrawer(): void {
    this._mobileNavOpen.set(false);
    this._cartDrawerOpen.set(true);
  }

  setMobileNavOpen(open: boolean): void {
    if (open) {
      this._cartDrawerOpen.set(false);
    }
    this._mobileNavOpen.set(open);
  }

  setCartDrawerOpen(open: boolean): void {
    if (open) {
      this._mobileNavOpen.set(false);
    }
    this._cartDrawerOpen.set(open);
  }

  closeAll(): void {
    this._mobileNavOpen.set(false);
    this._cartDrawerOpen.set(false);
  }
}
