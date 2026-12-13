import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  OnInit,
  untracked,
} from '@angular/core';
import { CategoryStore } from '../../../catalog/data/category.store';
import { CategoryBento } from '../../components/category-bento/category-bento';
import { FeaturedProducts } from '../../components/featured-products/featured-products';
import { HeroSection } from '../../components/hero/hero-section';
import { LifestyleEditorial } from '../../components/lifestyle-editorial/lifestyle-editorial';
import { ProductCollection } from '../../components/product-collection/product-collection';
import { ProductSpotlight } from '../../components/product-spotlight/product-spotlight';
import { HomeCatalogStore } from '../../data/home-catalog.store';
import { HomepageMotionService } from '../../motion/homepage-motion.service';

@Component({
  selector: 'app-home-page',
  standalone: true,
  imports: [
    HeroSection,
    CategoryBento,
    FeaturedProducts,
    ProductSpotlight,
    LifestyleEditorial,
    ProductCollection,
  ],
  providers: [HomepageMotionService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class HomePage implements OnInit {
  private readonly categoryStore = inject(CategoryStore);
  private readonly homeCatalog = inject(HomeCatalogStore);
  private readonly motionService = inject(HomepageMotionService);
  private readonly hostEl = inject(ElementRef<HTMLElement>);

  constructor() {
    afterNextRender({
      write: () => {
        void this.motionService.init(this.hostEl.nativeElement);
      },
    });

    effect(() => {
      const catStatus = this.categoryStore.status();
      const topStatus = this.homeCatalog.topRatedStatus();
      const listStatus = this.homeCatalog.catalogStatus();

      untracked(() => {
        if (catStatus === 'loaded' || topStatus === 'loaded' || listStatus === 'loaded') {
          queueMicrotask(() => {
            this.motionService.refreshDynamicSections(this.hostEl.nativeElement);
          });
        }
      });
    });
  }

  ngOnInit(): void {
    this.categoryStore.loadCategories();
    this.homeCatalog.loadHomeCatalog();
  }
}
