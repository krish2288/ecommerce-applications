import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type BrandLogoVariant = 'horizontal' | 'compact';
export type BrandLogoSurface = 'light' | 'dark';
export type BrandLogoSize = 'sm' | 'md' | 'lg';

@Component({
  selector: 'app-brand-logo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './brand-logo.html',
  styleUrl: './brand-logo.scss',
})
export class BrandLogo {
  readonly variant = input<BrandLogoVariant>('horizontal');
  readonly surface = input<BrandLogoSurface>('light');
  readonly size = input<BrandLogoSize>('md');
  readonly label = input<string>('BREVIK');
  readonly decorative = input<boolean>(false);

  protected readonly iconPixels = computed(() => {
    switch (this.size()) {
      case 'sm':
        return 24;
      case 'lg':
        return 36;
      default:
        return 28;
    }
  });

  protected readonly hostClasses = computed(
    () =>
      `brand-logo brand-logo--${this.variant()} brand-logo--${this.surface()} brand-logo--${this.size()}`,
  );

  protected readonly accessibleLabel = computed(() =>
    this.decorative() ? null : this.label().trim() || 'BREVIK',
  );
}
