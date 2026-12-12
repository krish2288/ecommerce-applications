import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CategoryStore } from '../../../features/catalog/data/category.store';
import { BrandLogo } from '../../../shared/branding/brand-logo/brand-logo';

@Component({
  selector: 'app-storefront-footer',
  standalone: true,
  imports: [RouterLink, BrandLogo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './storefront-footer.html',
  styleUrl: './storefront-footer.scss',
})
export class StorefrontFooter {
  protected readonly categoryStore = inject(CategoryStore);
  protected readonly currentYear = new Date().getFullYear();
}
