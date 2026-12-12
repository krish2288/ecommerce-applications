import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

@Component({
  selector: 'app-tooltip-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './tooltip-panel.html',
  styleUrl: './tooltip-panel.scss',
})
export class TooltipPanel {
  readonly message = signal('');
}
