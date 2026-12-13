import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  OnInit,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UpdateProfileRequest, UserProfile } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Breadcrumb, BreadcrumbItem } from '../../../../shared/ui/breadcrumb/breadcrumb';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ErrorState } from '../../../../shared/ui/error-state/error-state';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import {
  optionalPhoneValidator,
  trimmedLengthValidator,
  trimmedRequiredValidator,
} from '../../../auth/auth-validators';
import { ProfileStore } from '../../data/profile.store';
import { CanDeactivateAccountForm, IN_ACCOUNT_SHELL } from '../../data/profile-unsaved.guard';

@Component({
  selector: 'app-profile-page',
  standalone: true,
  imports: [
    DatePipe,
    ReactiveFormsModule,
    RouterLink,
    Breadcrumb,
    Badge,
    Button,
    ErrorState,
    Icon,
    Input,
    Skeleton,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile.html',
  styleUrl: './profile.scss',
})
export class ProfilePage implements OnInit, CanDeactivateAccountForm {
  private readonly fb = inject(FormBuilder);
  protected readonly authStore = inject(AuthStore);
  protected readonly profileStore = inject(ProfileStore);
  protected readonly inAccountShell = inject(IN_ACCOUNT_SHELL);
  private readonly confirmDialog = inject(ConfirmDialogService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  private readonly formStateTick = signal(0);

  protected readonly breadcrumbs: readonly BreadcrumbItem[] = [
    { label: 'Storefront', route: '/' },
    { label: 'My Profile' },
  ];

  protected readonly form = this.fb.nonNullable.group({
    firstName: [
      '',
      [trimmedRequiredValidator(), trimmedLengthValidator(2, 50, 'First name')],
    ],
    lastName: [
      '',
      [trimmedRequiredValidator(), trimmedLengthValidator(2, 50, 'Last name')],
    ],
    email: [''],
    phone: ['', [optionalPhoneValidator(true)]],
  });

  protected readonly hasStoredPhone = computed(
    () => Boolean(this.profileStore.profile()?.phone?.trim()),
  );

  protected readonly isDirty = computed(() => {
    this.formStateTick();
    return this.form.dirty;
  });

  protected readonly canSubmit = computed(() => {
    this.formStateTick();
    return (
      this.form.dirty &&
      this.form.valid &&
      !this.profileStore.saving() &&
      this.phoneClearError() === null
    );
  });

  protected readonly phoneClearError = computed(() => {
    this.formStateTick();
    const server = this.profileStore.fieldErrors()['phone'];
    if (server) {
      return server;
    }
    const ctrl = this.form.controls.phone;
    if (this.hasStoredPhone() && ctrl.value.trim() === '' && (ctrl.dirty || ctrl.touched)) {
      return 'Existing phone numbers cannot be cleared to blank; enter 10 to 20 characters or discard changes.';
    }
    return null;
  });

  protected readonly roleLabel = computed(() => {
    const role = this.profileStore.profile()?.role?.toUpperCase();
    if (role === 'ADMIN') {
      return 'Administrator';
    }
    if (role === 'CUSTOMER') {
      return 'Customer';
    }
    return this.profileStore.profile()?.role ?? 'Customer';
  });

  protected readonly statusBadgeVariant = computed(() => {
    const status = this.profileStore.profile()?.status?.toUpperCase();
    return status === 'ACTIVE' ? 'success' : 'warning';
  });

  constructor() {
    effect(() => {
      const saving = this.profileStore.saving();
      untracked(() => {
        if (saving) {
          this.form.disable({ emitEvent: false });
        } else {
          this.form.enable({ emitEvent: false });
        }
      });
    });

    effect(() => {
      const profile = this.profileStore.profile();
      untracked(() => {
        if (profile) {
          this.syncFormFromProfile(profile);
        }
      });
    });

    effect(() => {
      const isAnonymous = this.authStore.isAnonymous();
      const endReason = this.authStore.sessionEndReason();
      untracked(() => {
        if (isAnonymous && endReason === 'expired') {
          this.toast.warning('Session expired', 'Please sign in again to continue.');
          void this.router.navigate(['/auth/login'], {
            queryParams: { returnUrl: '/account/profile' },
          });
        }
      });
    });
  }

  ngOnInit(): void {
    this.form.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.formStateTick.update((n) => n + 1);
    });

    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.profileStore.clearSaveErrors();
    });

    this.profileStore.loadProfile();
  }

  protected fieldError(field: 'firstName' | 'lastName'): string | null {
    return this.profileStore.fieldErrors()[field] ?? null;
  }

  confirmDeactivateWhenDirty() {
    if (!this.form.dirty || !this.authStore.isAuthenticated()) {
      return true;
    }
    return this.confirmDialog.confirm({
      title: 'Discard unsaved profile changes?',
      message: 'You have unsaved edits to your profile details. Leave without saving?',
      confirmLabel: 'Leave page',
      cancelLabel: 'Keep editing',
      variant: 'destructive',
    });
  }

  protected retryLoad(): void {
    this.profileStore.loadProfile(true);
  }

  protected discardChanges(): void {
    const profile = this.profileStore.profile();
    if (!profile || !this.form.dirty || this.profileStore.saving()) {
      return;
    }

    this.confirmDialog
      .confirm({
        title: 'Discard profile changes?',
        message: 'Unsaved edits to your name or phone number will be reverted.',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        variant: 'destructive',
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((confirmed) => {
        if (confirmed) {
          this.profileStore.clearSaveErrors();
          this.syncFormFromProfile(profile);
        }
      });
  }

  protected onSubmit(): void {
    if (this.profileStore.saving()) {
      return;
    }

    this.profileStore.clearSaveErrors();

    if (this.form.invalid || this.phoneClearError() !== null) {
      this.form.markAllAsTouched();
      this.formStateTick.update((n) => n + 1);
      return;
    }

    if (!this.form.dirty) {
      return;
    }

    const raw = this.form.getRawValue();
    const trimmedPhone = raw.phone.trim();
    const payload: UpdateProfileRequest = {
      firstName: raw.firstName.trim(),
      lastName: raw.lastName.trim(),
      ...(trimmedPhone ? { phone: trimmedPhone } : {}),
    };

    this.profileStore
      .updateProfile(payload)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toast.success('Profile updated', 'Your account details have been saved.');
        },
        error: () => undefined,
      });
  }

  private syncFormFromProfile(profile: UserProfile): void {
    this.form.reset(
      {
        firstName: profile.firstName,
        lastName: profile.lastName,
        email: profile.email,
        phone: profile.phone ?? '',
      },
      { emitEvent: false },
    );
    this.form.markAsPristine();
    this.form.markAsUntouched();
    this.formStateTick.update((n) => n + 1);
  }
}
