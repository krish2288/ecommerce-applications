import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

interface FoundationCapability {
  readonly label: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-foundation',
  templateUrl: './foundation.html',
  styleUrl: './foundation.scss',
})
export class Foundation {
  protected readonly brand = signal('BREVIK');
  protected readonly subtitle = signal('Architectural Commerce — Angular 22 Foundation');
  protected readonly capabilities = signal<readonly FoundationCapability[]>([
    { label: 'Standalone · Zoneless' },
    { label: 'Strict TypeScript 6.0' },
    { label: 'Vitest Ready' },
  ]);
}
