import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { BrandLogo } from '../../shared/branding/brand-logo/brand-logo';
import { Button } from '../../shared/ui/button/button';
import { Icon } from '../../shared/ui/icon/icon';
import { ToastService } from '../../shared/ui/toast/toast.service';

@Component({
  selector: 'app-checkout-layout',
  standalone: true,
  imports: [RouterLink, RouterOutlet, BrandLogo, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './checkout-layout.html',
  styleUrl: './checkout-layout.scss',
})
export class CheckoutLayout {
  protected readonly authStore = inject(AuthStore);
  private readonly authService = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  protected readonly currentYear = new Date().getFullYear();

  protected readonly customerLabel = computed(() => {
    const user = this.authStore.user();
    if (!user) {
      return '';
    }
    const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
    return name || user.email;
  });

  protected skipToMain(event: Event, main: HTMLElement): void {
    event.preventDefault();
    main.focus();
  }

  protected signOut(): void {
    this.authService.logout();
    this.toast.info('Signed out', 'Your session has been closed.');
    void this.router.navigateByUrl('/');
  }
}
