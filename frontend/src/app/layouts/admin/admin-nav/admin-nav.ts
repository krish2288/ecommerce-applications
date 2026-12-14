import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { Icon, IconName } from '../../../shared/ui/icon/icon';

export interface AdminNavItem {
  readonly id: string;
  readonly label: string;
  readonly route: string;
  readonly icon: IconName;
  readonly section: 'OPERATIONS OVERVIEW' | 'COMMERCE MANAGEMENT' | 'FINANCIAL & DELIVERY';
  readonly scheduledPhase?: string;
}

export interface AdminNavGroup {
  readonly heading: AdminNavItem['section'];
  readonly items: readonly AdminNavItem[];
}

export interface AdminIdentitySummary {
  readonly name: string;
  readonly email: string;
  readonly initials: string;
}

@Component({
  selector: 'app-admin-nav',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-nav.html',
  styleUrl: './admin-nav.scss',
})
export class AdminNav {
  readonly groups = input.required<readonly AdminNavGroup[]>();
  readonly identity = input.required<AdminIdentitySummary>();
  readonly theme = input<'dark' | 'light'>('dark');

  readonly navigated = output<void>();
  readonly signOutRequested = output<void>();
}
