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
import { PriceDisplay } from '../../../../shared/commerce/price-display/price-display';
import { QuantitySelector } from '../../../../shared/commerce/quantity-selector/quantity-selector';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';
import { Button } from '../../../../shared/ui/button/button';
import { EmptyState } from '../../../../shared/ui/empty-state/empty-state';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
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

  protected readonly formattedStatus = computed(() => {
    const raw = (this.store.product()?.status ?? 'ACTIVE').toUpperCase();
    if (raw === 'DISCONTINUED') {
      return 'Discontinued';
    }
    if (raw === 'INACTIVE') {
      return 'Inactive';
    }
    return 'Active';
  });

  protected readonly purchaseCaption = computed(() => {
    const summary = this.store.availabilitySummary();
    if (summary.canPurchase) {
      return 'Live stock and quantity verified. Shopping bag and direct checkout activate in Phase 9.8.';
    }
    return summary.detail;
  });

  protected readonly stickyButtonLabel = computed(() => {
    const summary = this.store.availabilitySummary();
    switch (summary.kind) {
      case 'checking':
        return 'Checking Stock...';
      case 'in-stock':
        return 'Bag in Phase 9.8';
      case 'out-of-stock':
        return 'Out of Stock';
      case 'insufficient-quantity':
        return 'Adjust Quantity';
      case 'product-unavailable':
      case 'inventory-unavailable':
        return 'Unavailable';
      case 'service-unavailable':
        return 'Stock Unconfirmed';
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

  protected browseCatalog(): void {
    void this.router.navigateByUrl('/catalog');
  }
}
