import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  signal,
  untracked,
} from '@angular/core';
import { PRODUCT_FALLBACK_IMAGE } from '../../../features/catalog/data/product.model';

@Component({
  selector: 'app-product-image',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './product-image.html',
  styleUrl: './product-image.scss',
})
export class ProductImage {
  readonly src = input<string | null | undefined>(null);
  readonly alt = input.required<string>();
  readonly fallbackSrc = input<string>(PRODUCT_FALLBACK_IMAGE);
  readonly aspectRatio = input<string>('4 / 3');
  readonly loading = input<'eager' | 'lazy'>('lazy');
  readonly fetchPriority = input<'high' | 'low' | 'auto'>('auto');
  readonly darkSurface = input<boolean>(false);

  private readonly loadError = signal(false);

  protected readonly resolvedSrc = computed(() => {
    const primary = this.src()?.trim();
    if (!primary || this.loadError()) {
      return this.fallbackSrc();
    }
    return primary;
  });

  protected readonly isShowingFallback = computed(
    () => this.loadError() || !this.src()?.trim() || this.src() === this.fallbackSrc(),
  );

  constructor() {
    effect(() => {
      this.src();
      untracked(() => {
        this.loadError.set(false);
      });
    });
  }

  protected onImageError(): void {
    if (!this.loadError()) {
      this.loadError.set(true);
    }
  }
}
