import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type SkeletonVariant = 'line' | 'rect' | 'circle';

@Component({
  selector: 'app-skeleton',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './skeleton.html',
  styleUrl: './skeleton.scss',
})
export class Skeleton {
  readonly variant = input<SkeletonVariant>('line');
  readonly width = input<string>('100%');
  readonly height = input<string | null>(null);
  readonly lines = input<number>(1);

  protected readonly itemIndices = computed(() => {
    const count = this.variant() === 'line' ? Math.max(1, Math.min(10, Math.trunc(this.lines()))) : 1;
    return Array.from({ length: count }, (_, idx) => idx);
  });

  protected readonly resolvedHeight = computed(() => {
    const explicit = this.height()?.trim();
    if (explicit) {
      return explicit;
    }
    switch (this.variant()) {
      case 'circle':
        return '40px';
      case 'rect':
        return '120px';
      default:
        return '14px';
    }
  });
}
