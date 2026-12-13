import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-hero-section',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './hero-section.html',
  styleUrl: './hero-section.scss',
})
export class HeroSection {
  protected scrollToCategories(event: Event): void {
    event.preventDefault();
    const el = document.getElementById('categories');
    if (el) {
      el.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }
}
