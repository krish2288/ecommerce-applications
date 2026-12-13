import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterOutlet } from '@angular/router';
import { map, startWith } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { AuthStore } from '../../core/auth/auth.store';
import { AccountHeader } from '../../features/account/components/account-header/account-header';
import { AccountNavigation } from '../../features/account/components/account-navigation/account-navigation';
import { ToastService } from '../../shared/ui/toast/toast.service';
import { IN_ACCOUNT_SHELL } from '../../features/account/data/profile-unsaved.guard';

@Component({
  selector: 'app-account-layout',
  standalone: true,
  imports: [RouterOutlet, AccountHeader, AccountNavigation],
  providers: [{ provide: IN_ACCOUNT_SHELL, useValue: true }],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-layout.html',
  styleUrl: './account-layout.scss',
})
export class AccountLayout {
  protected readonly authStore = inject(AuthStore);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      map(() => this.router.url),
      startWith(this.router.url),
    ),
    { initialValue: this.router.url },
  );

  protected readonly currentPath = computed(() =>
    this.currentUrl().split('?')[0].split('#')[0],
  );

  protected readonly sectionLabel = computed(() => {
    const path = this.currentPath();
    if (path.startsWith('/account/profile')) {
      return 'Profile & Contact Details';
    }
    if (path.startsWith('/account/payments/')) {
      return 'Payment Details';
    }
    if (path.startsWith('/account/payments')) {
      return 'Payment History';
    }
    if (path.startsWith('/account/notifications')) {
      return 'Notifications';
    }
    if (path.startsWith('/account/orders/')) {
      return 'Order Details';
    }
    return 'My Orders';
  });

  protected onSignOut(): void {
    this.authService.logout();
    this.toast.info('Signed out', 'Your session has been closed.');
    void this.router.navigate(['/']);
  }
}
