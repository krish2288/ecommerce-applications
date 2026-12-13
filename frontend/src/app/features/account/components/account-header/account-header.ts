import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { AuthUser } from '../../../../core/auth/auth.model';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';

@Component({
  selector: 'app-account-header',
  standalone: true,
  imports: [Badge, Breadcrumb],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-header.html',
  styleUrl: './account-header.scss',
})
export class AccountHeader {
  readonly user = input<AuthUser | null>(null);
  readonly sectionLabel = input<string>('My Orders');

  protected readonly breadcrumbs = computed<readonly BreadcrumbItem[]>(() => [
    { label: 'Storefront', route: '/' },
    { label: 'Account', route: '/account/orders' },
    { label: this.sectionLabel() },
  ]);

  protected readonly displayName = computed(() => {
    const current = this.user();
    if (!current) {
      return 'BREVIK Customer';
    }
    const full = `${current.firstName ?? ''} ${current.lastName ?? ''}`.trim();
    return full || current.email;
  });

  protected readonly isAdmin = computed(
    () => this.user()?.role?.toUpperCase() === 'ADMIN',
  );
}
