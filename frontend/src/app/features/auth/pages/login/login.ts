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
import { AuthService } from '../../../../core/auth/auth.service';
import { ApiError } from '../../../../core/errors/api-error.model';
import { sanitizeReturnUrl } from '../../../../core/utils/safe-return-url';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { trimmedEmailValidator, trimmedRequiredValidator } from '../../auth-validators';

@Component({
  selector: 'app-login-page',
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, Input, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './login.html',
  styleUrl: './login.scss',
})
export class LoginPage implements OnInit {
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

  protected readonly registerQueryParams = computed(() => {
    const raw = this.queryParams()?.get('returnUrl');
    const safe = sanitizeReturnUrl(raw, '/');
    return safe !== '/' ? { returnUrl: safe } : null;
  });

  protected readonly isSubmitting = signal(false);
  protected readonly serverErrorMessage = signal<string | null>(null);
  protected readonly serverFieldErrors = signal<Readonly<Record<string, string>>>({});

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [trimmedRequiredValidator(), trimmedEmailValidator(), Validators.maxLength(100)]],
    password: ['', [trimmedRequiredValidator()]],
  });

  ngOnInit(): void {
    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.serverErrorMessage() !== null) {
        this.serverErrorMessage.set(null);
      }
      if (Object.keys(this.serverFieldErrors()).length > 0) {
        this.serverFieldErrors.set({});
      }
    });
  }

  protected fieldError(field: 'email' | 'password'): string | null {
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
      return;
    }

    const raw = this.form.getRawValue();
    this.isSubmitting.set(true);
    this.form.disable({ emitEvent: false });

    this.authService
      .login({
        email: raw.email.trim(),
        password: raw.password,
      })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.isSubmitting.set(false);
          this.form.enable({ emitEvent: false });
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('Signed in', 'Welcome back to BREVIK.');
          void this.router.navigateByUrl(this.safeReturnUrl());
        },
        error: (err: unknown) => {
          if (err instanceof ApiError) {
            if (err.fieldErrors) {
              this.serverFieldErrors.set(err.fieldErrors);
            }
            this.serverErrorMessage.set(err.message);
            return;
          }
          this.serverErrorMessage.set('Unable to sign in right now. Please try again.');
        },
      });
  }
}
