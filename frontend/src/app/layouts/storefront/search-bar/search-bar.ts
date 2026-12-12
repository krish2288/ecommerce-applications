import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
  signal,
  ViewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { Icon } from '../../../shared/ui/icon/icon';
import { createControlId } from '../../../shared/ui/internal/form-control-state';

@Component({
  selector: 'app-search-bar',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './search-bar.html',
  styleUrl: './search-bar.scss',
})
export class SearchBar {
  private readonly router = inject(Router);

  @ViewChild('searchInput') private searchInput?: ElementRef<HTMLInputElement>;

  readonly placeholder = input<string>('Search BREVIK catalog...');
  readonly ariaLabel = input<string>('Search catalog');

  readonly searched = output<string>();

  protected readonly inputId = createControlId('brevik-search');
  protected readonly query = signal('');

  protected onInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.query.set(target?.value ?? '');
  }

  protected clearQuery(): void {
    this.query.set('');
    this.searchInput?.nativeElement.focus();
  }

  protected onSubmit(event: Event): void {
    event.preventDefault();
    const trimmed = this.query().trim();
    if (!trimmed) {
      this.searchInput?.nativeElement.focus();
      return;
    }

    this.searched.emit(trimmed);
    void this.router.navigate(['/catalog/search'], {
      queryParams: { q: trimmed },
    });
  }
}
