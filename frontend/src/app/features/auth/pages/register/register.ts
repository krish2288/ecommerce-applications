import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { RegisterRequest } from '../../../../core/auth/auth.model';
import { AuthService } from '../../../../core/auth/auth.service';
import { ApiError } from '../../../../core/errors/api-error.model';
import { sanitizeReturnUrl } from '../../../../core/utils/safe-return-url';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import {
  optionalPhoneValidator,
  passwordMatchValidator,
  trimmedEmailValidator,
  trimmedLengthValidator,
  trimmedRequiredValidator,
} from '../../auth-validators';

@Component({
  selector: 'app-register-page',
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, Input, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './register.html',
  styleUrl: './register.scss',
})
export class RegisterPage implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly queryParams = toSignal(this.route.queryParamMap);

  protected readonly safeReturnUrl = computed(() =>
    sanitizeReturnUrl(this.queryParams()?.get('returnUrl'), '/'),
  );

  protected readonly loginQueryParams = computed(() => {
    const raw = this.queryParams()?.get('returnUrl');
    const safe = sanitizeReturnUrl(raw, '/');
    return safe !== '/' ? { returnUrl: safe } : null;
  });

  protected readonly isSubmitting = signal(false);
  protected readonly serverErrorMessage = signal<string | null>(null);
  protected readonly serverFieldErrors = signal<Readonly<Record<string, string>>>({});
  private readonly formStateTick = signal(0);

  protected readonly form = this.fb.nonNullable.group(
    {
      firstName: [
        '',
        [trimmedRequiredValidator(), trimmedLengthValidator(2, 50, 'First name')],
      ],
      lastName: [
        '',
        [trimmedRequiredValidator(), trimmedLengthValidator(2, 50, 'Last name')],
      ],
      email: ['', [trimmedRequiredValidator(), trimmedEmailValidator(), Validators.maxLength(100)]],
      phone: ['', [optionalPhoneValidator(true)]],
      password: [
        '',
        [
          trimmedRequiredValidator(),
          Validators.minLength(6),
          Validators.maxLength(100),
        ],
      ],
      confirmPassword: ['', [Validators.required]],
    },
    { validators: passwordMatchValidator },
  );

  protected readonly confirmPasswordError = computed(() => {
    this.formStateTick();
    const server = this.serverFieldErrors()['confirmPassword'];
    if (server) {
      return server;
    }
    const ctrl = this.form.controls.confirmPassword;
    if (this.form.hasError('passwordMismatch') && ctrl.touched) {
      return 'Passwords do not match.';
    }
    return null;
  });

  ngOnInit(): void {
    this.form.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.formStateTick.update((n) => n + 1);
    });

    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.serverErrorMessage() !== null) {
        this.serverErrorMessage.set(null);
      }
      if (Object.keys(this.serverFieldErrors()).length > 0) {
        this.serverFieldErrors.set({});
      }
    });
  }

  protected fieldError(
    field: 'firstName' | 'lastName' | 'email' | 'phone' | 'password',
  ): string | null {
    return this.serverFieldErrors()[field] ?? null;
  }

  protected onSubmit(): void {
    if (this.isSubmitting()) {
      return;
    }

    this.serverErrorMessage.set(null);
    this.serverFieldErrors.set({});

    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.formStateTick.update((n) => n + 1);
      return;
    }

    const raw = this.form.getRawValue();
    const trimmedPhone = raw.phone.trim();
    const payload: RegisterRequest = {
      firstName: raw.firstName.trim(),
      lastName: raw.lastName.trim(),
      email: raw.email.trim(),
      ...(trimmedPhone ? { phone: trimmedPhone } : {}),
      password: raw.password,
    };

    this.isSubmitting.set(true);
    this.form.disable({ emitEvent: false });

    this.authService
      .register(payload)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.isSubmitting.set(false);
          this.form.enable({ emitEvent: false });
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('Account created', 'Welcome to BREVIK.');
          void this.router.navigateByUrl(this.safeReturnUrl());
        },
        error: (err: unknown) => {
          if (err instanceof ApiError) {
            if (err.fieldErrors) {
              this.serverFieldErrors.set(err.fieldErrors);
            } else if (err.errorCode === 'DUPLICATE_EMAIL' || err.status === 409) {
              this.serverFieldErrors.set({ email: err.message });
            }
            this.serverErrorMessage.set(err.message);
            return;
          }
          this.serverErrorMessage.set('Unable to create account right now. Please try again.');
        },
      });
  }
}
