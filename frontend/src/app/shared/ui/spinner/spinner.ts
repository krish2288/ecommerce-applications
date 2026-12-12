import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type SpinnerSize = 'sm' | 'md' | 'lg';
export type SpinnerSurface = 'light' | 'dark';

@Component({
  selector: 'app-spinner',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './spinner.html',
  styleUrl: './spinner.scss',
})
export class Spinner {
  readonly size = input<SpinnerSize>('md');
  readonly surface = input<SpinnerSurface>('light');
  readonly label = input<string>('Loading');
  readonly inline = input<boolean>(false);

  protected readonly resolvedLabel = computed(() => this.label().trim() || 'Loading');
}
