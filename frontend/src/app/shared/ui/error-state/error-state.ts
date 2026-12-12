import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button } from '../button/button';
import { Icon } from '../icon/icon';

@Component({
  selector: 'app-error-state',
  standalone: true,
  imports: [Icon, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './error-state.html',
  styleUrl: './error-state.scss',
})
export class ErrorState {
  readonly title = input<string>('Unable to load information');
  readonly message = input.required<string>();
  readonly retryLabel = input<string | null>('Try Again');
  readonly retrying = input<boolean>(false);

  readonly retry = output<void>();
}
