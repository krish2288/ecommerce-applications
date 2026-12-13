import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthStore } from '../../../../core/auth/auth.store';
import { StorefrontOverlayService } from '../../../../core/services/storefront-overlay.service';
import { sanitizeReturnUrl } from '../../../../core/utils/safe-return-url';
import { PriceDisplay } from '../../../../shared/commerce/price-display/price-display';
import { QuantitySelector } from '../../../../shared/commerce/quantity-selector/quantity-selector';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { CART_MAX_ITEM_QUANTITY } from '../../../cart/data/cart.model';
import { CartStore } from '../../../cart/data/cart.store';
import { ProductAvailability } from '../../components/product-availability/product-availability';
import { ProductMedia } from '../../components/product-media/product-media';
import { RelatedProducts } from '../../components/related-products/related-products';
import { ProductDetailsStore } from '../../data/product-details.store';

@Component({
  selector: 'app-product-details-page',
  standalone: true,
  imports: [
    RouterLink,
    Breadcrumb,
    Button,
    EmptyState,
    ErrorState,
    Skeleton,
    PriceDisplay,
    QuantitySelector,
    ProductMedia,
    ProductAvailability,
    RelatedProducts,
  ],
  providers: [ProductDetailsStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-details.html',
  styleUrl: './product-details.scss',
})
export class ProductDetailsPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly title = inject(Title);
  private readonly document = inject(DOCUMENT);
  private readonly authStore = inject(AuthStore);
  private readonly cartStore = inject(CartStore);
  private readonly overlayService = inject(StorefrontOverlayService);
  private readonly toast = inject(ToastService);
  protected readonly store = inject(ProductDetailsStore);

  private readonly primaryActionsRef = viewChild<ElementRef<HTMLElement>>('primaryActions');

  protected readonly primaryActionsVisible = signal(true);
  protected readonly footerVisible = signal(false);

  protected readonly showMobileStickyBar = computed(() => {
    if (this.store.productStatus() !== 'loaded' || !this.store.product()) {
      return false;
    }
    return !this.primaryActionsVisible() && !this.footerVisible();
  });

  protected readonly existingBagQuantity = computed(() => {
    const product = this.store.product();
    if (!product || !this.authStore.isAuthenticated()) {
      return 0;
    }
    return this.cartStore.quantityInCart(product.id);
  });

  protected readonly directPurchaseMaxQuantity = computed<number | null>(() => {
    const available = this.store.availabilitySummary().availableQuantity;
    if (available === null) {
      return null;
    }
    return Math.min(available, CART_MAX_ITEM_QUANTITY);
  });

  protected readonly selectorMaxQuantity = computed<number | null>(() => {
    const max = this.directPurchaseMaxQuantity();
    return max === null ? null : Math.max(1, max);
  });

  protected readonly remainingAddQuota = computed<number | null>(() => {
    const max = this.directPurchaseMaxQuantity();
    if (max === null) {
      return null;
    }
    return Math.max(0, max - this.existingBagQuantity());
  });

  protected readonly isBagCapacityExhausted = computed(() => {
    const remaining = this.remainingAddQuota();
    return (
      this.store.availabilitySummary().kind === 'in-stock' &&
      remaining !== null &&
      remaining <= 0
    );
  });

  protected readonly exceedsBagRemainingQuota = computed(() => {
    if (!this.authStore.isAuthenticated()) {
      return false;
    }
    const remaining = this.remainingAddQuota();
    return (
      this.store.availabilitySummary().kind === 'in-stock' &&
      remaining !== null &&
      this.store.quantity() > remaining
    );
  });

  protected readonly isAddingToBag = computed(() => {
    const product = this.store.product();
    return product ? this.cartStore.isAddingProduct(product.id) : false;
  });

  protected readonly canAdjustQuantity = computed(
    () => this.store.availabilitySummary().canAdjustQuantity && !this.isAddingToBag(),
  );

  protected readonly canSubmitBuyNow = computed(() => {
    if (
      this.store.productStatus() !== 'loaded' ||
      !this.store.isProductActive() ||
      this.isAddingToBag()
    ) {
      return false;
    }
    const summary = this.store.availabilitySummary();
    if (!summary.canPurchase || summary.kind !== 'in-stock') {
      return false;
    }
    if (this.store.quantityValidationError()) {
      return false;
    }
    const qty = this.store.quantity();
    const max = this.directPurchaseMaxQuantity();
    return Number.isSafeInteger(qty) && qty >= 1 && (max === null || qty <= max);
  });

  protected readonly buyNowButtonDisabled = computed(() => !this.canSubmitBuyNow());

  protected readonly canSubmitAddToBag = computed(() => {
    if (
      this.store.productStatus() !== 'loaded' ||
      !this.store.isProductActive() ||
      this.isAddingToBag()
    ) {
      return false;
    }
    const summary = this.store.availabilitySummary();
    if (!summary.canPurchase) {
      return false;
    }
    if (this.store.quantityValidationError()) {
      return false;
    }
    if (this.isBagCapacityExhausted()) {
      return false;
    }
    const qty = this.store.quantity();
    const remaining = this.remainingAddQuota();
    if (remaining !== null && qty > remaining) {
      return false;
    }
    return Number.isSafeInteger(qty) && qty >= 1;
  });

  protected readonly addToBagButtonDisabled = computed(() => {
    if (this.store.productStatus() !== 'loaded' || !this.store.isProductActive()) {
      return true;
    }
    if (!this.authStore.isAuthenticated()) {
      // Allow guest shoppers to click Add to Bag to reach sign-in cleanly when item is in stock
      return (
        this.store.availabilitySummary().kind !== 'in-stock' ||
        !!this.store.quantityValidationError()
      );
    }
    return !this.canSubmitAddToBag();
  });

  protected readonly stickyActionDisabled = computed(() => {
    if (this.isAddingToBag()) {
      return true;
    }
    if (
      !this.authStore.isAuthenticated() &&
      this.store.availabilitySummary().kind === 'in-stock' &&
      !this.store.quantityValidationError()
    ) {
      return false;
    }
    if (this.store.availabilitySummary().kind === 'service-unavailable') {
      return false;
    }
    return !this.canSubmitAddToBag();
  });

  protected readonly breadcrumbs = computed<readonly BreadcrumbItem[]>(() => {
    const base: BreadcrumbItem[] = [
      { label: 'Home', route: '/' },
      { label: 'Catalog', route: '/catalog' },
    ];
    const p = this.store.product();
    if (!p) {
      return [...base, { label: 'Product Details' }];
    }
    if (p.categoryName && Number.isSafeInteger(p.categoryId) && p.categoryId > 0) {
      base.push({
        label: p.categoryName,
        route: '/catalog',
        queryParams: { categoryId: p.categoryId },
      });
    }
    base.push({ label: p.name });
    return base;
  });

  protected readonly formattedRating = computed(() => {
    const rating = this.store.product()?.rating ?? 0;
    return rating > 0 ? rating.toFixed(1) : null;
  });

  protected readonly purchaseCaption = computed(() => {
    if (this.isBagCapacityExhausted()) {
      return `Your bag already holds ${this.existingBagQuantity()} unit(s), matching current available stock for bag additions. Buy Now can still proceed directly with up to ${this.directPurchaseMaxQuantity()} unit(s).`;
    }
    if (this.exceedsBagRemainingQuota()) {
      return `You already have ${this.existingBagQuantity()} in your bag (${this.remainingAddQuota()} more allowed for Add to Bag). Reduce quantity to add to bag, or use Buy Now for ${this.store.quantity()} unit(s).`;
    }
    const summary = this.store.availabilitySummary();
    if (summary.canPurchase) {
      return 'Add to your saved shopping bag or choose Buy Now for direct checkout.';
    }
    return summary.detail;
  });

  protected readonly stickyButtonLabel = computed(() => {
    if (this.isAddingToBag()) {
      return 'Adding...';
    }
    if (this.isBagCapacityExhausted()) {
      return 'Max in Bag';
    }
    const summary = this.store.availabilitySummary();
    switch (summary.kind) {
      case 'checking':
        return 'Checking...';
      case 'in-stock':
        return 'Add to Bag';
      case 'out-of-stock':
        return 'Out of Stock';
      case 'insufficient-quantity':
        return 'Adjust Qty';
      case 'product-unavailable':
      case 'inventory-unavailable':
        return 'Unavailable';
      case 'service-unavailable':
        return 'Retry Stock';
    }
  });

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.primaryActionsVisible.set(true);
      this.footerVisible.set(false);
      this.store.loadByRouteId(params.get('id'));
    });

    effect(() => {
      const status = this.store.productStatus();
      const product = this.store.product();
      if (status === 'loaded' && product) {
        this.title.setTitle(`${product.name} — BREVIK`);
      } else if (status === 'not-found') {
        this.title.setTitle('Product Not Found — BREVIK');
      } else if (status === 'invalid-id') {
        this.title.setTitle('Invalid Product Link — BREVIK');
      } else if (status === 'error') {
        this.title.setTitle('Product Unavailable — BREVIK');
      } else {
        this.title.setTitle('Product Details — BREVIK');
      }
    });

    effect((onCleanup) => {
      const actionsEl = this.primaryActionsRef()?.nativeElement;
      if (!actionsEl || typeof IntersectionObserver === 'undefined') {
        this.primaryActionsVisible.set(true);
        this.footerVisible.set(false);
        return;
      }

      const actionsObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            this.primaryActionsVisible.set(entry.isIntersecting);
          }
        },
        { threshold: 0.05 },
      );
      actionsObserver.observe(actionsEl);

      const footerEl = this.document.querySelector('app-storefront-footer, footer');
      let footerObserver: IntersectionObserver | null = null;
      if (footerEl) {
        footerObserver = new IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (entry) {
              this.footerVisible.set(entry.isIntersecting);
            }
          },
          { threshold: 0.01 },
        );
        footerObserver.observe(footerEl);
      }

      onCleanup(() => {
        actionsObserver.disconnect();
        footerObserver?.disconnect();
      });
    });
  }

  protected async handleAddToBag(): Promise<void> {
    const product = this.store.product();
    if (!product || !this.store.isProductActive() || this.isAddingToBag()) {
      return;
    }

    if (!this.authStore.isAuthenticated()) {
      const candidateUrl = this.router.url.startsWith('/products/')
        ? this.router.url
        : `/products/${product.id}`;
      const safeReturnUrl = sanitizeReturnUrl(candidateUrl, `/products/${product.id}`);
      this.toast.info(
        'Sign in required',
        'Sign in to save items to your BREVIK shopping bag.',
      );
      void this.router.navigate(['/auth/login'], {
        queryParams: { returnUrl: safeReturnUrl },
      });
      return;
    }

    if (!this.canSubmitAddToBag()) {
      return;
    }

    const quantity = this.store.quantity();
    const res = await this.cartStore.addItem(product.id, quantity);
    if (res.outcome === 'aborted-session' || res.errorCode === 'DUPLICATE_IN_FLIGHT') {
      return;
    }

    if (res.ok) {
      this.toast.success(
        'Added to bag',
        `${product.name} (${quantity}) added to your shopping bag.`,
      );
      this.overlayService.openCartDrawer();
      return;
    }

    if (res.outcome === 'auth-required') {
      const safeReturnUrl = sanitizeReturnUrl(
        this.router.url,
        `/products/${product.id}`,
      );
      void this.router.navigate(['/auth/login'], {
        queryParams: { returnUrl: safeReturnUrl },
      });
      return;
    }

    if (res.outcome === 'uncertain-reconciled' || res.outcome === 'uncertain-failed') {
      this.toast.warning('Bag sync check', res.message);
      return;
    }

    this.toast.error('Unable to add to bag', res.message);
  }

  protected handleBuyNow(): void {
    const product = this.store.product();
    if (!product || !this.canSubmitBuyNow()) {
      return;
    }

    const qty = this.store.quantity();
    const targetUrl = `/checkout?mode=buyNow&productId=${product.id}&qty=${qty}`;

    if (!this.authStore.isAuthenticated()) {
      const safeReturnUrl = sanitizeReturnUrl(targetUrl, `/products/${product.id}`);
      this.toast.info(
        'Sign in required',
        'Sign in to continue directly to checkout with this item.',
      );
      void this.router.navigate(['/auth/login'], {
        queryParams: { returnUrl: safeReturnUrl },
      });
      return;
    }

    void this.router.navigate(['/checkout'], {
      queryParams: { mode: 'buyNow', productId: product.id, qty },
    });
  }

  protected handleStickyAction(): void {
    if (!this.authStore.isAuthenticated()) {
      void this.handleAddToBag();
      return;
    }
    if (this.store.availabilitySummary().kind === 'service-unavailable') {
      this.store.retryInventory();
      return;
    }
    void this.handleAddToBag();
  }

  protected browseCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
