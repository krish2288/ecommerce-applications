import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthResponse } from '../../../../core/auth/auth.model';
import { AuthService } from '../../../../core/auth/auth.service';
import { ApiError } from '../../../../core/errors/api-error.model';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { LoginPage } from './login';

describe('LoginPage', () => {
  function setup(
    loginSpy: ReturnType<typeof vi.fn>,
    returnUrl: string | null = null,
  ) {
    const query$ = new BehaviorSubject(
      convertToParamMap(returnUrl ? { returnUrl } : {}),
    );
    const toastSpy = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };

    TestBed.configureTestingModule({
      imports: [LoginPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: AuthService, useValue: { login: loginSpy } },
        { provide: ToastService, useValue: toastSpy },
        { provide: ActivatedRoute, useValue: { queryParamMap: query$.asObservable() } },
      ],
    });

    const fixture = TestBed.createComponent(LoginPage);
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    return { fixture, navSpy, toastSpy };
  }

  it('validates required/email fields cleanly without submitting invalid input', async () => {
    const loginSpy = vi.fn();
    const { fixture } = setup(loginSpy);
    await fixture.whenStable();

    const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();

    expect(loginSpy).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Email address is required.');
    expect(fixture.nativeElement.textContent).toContain('Password is required.');
  });

  it('prevents duplicate submissions while loading and navigates to sanitized returnUrl on success', async () => {
    const pending$ = new Subject<AuthResponse>();
    const loginSpy = vi.fn().mockReturnValue(pending$.asObservable());
    const { fixture, navSpy, toastSpy } = setup(loginSpy, '/account/profile');
    await fixture.whenStable();

    const comp = fixture.componentInstance as unknown as {
      form: {
        controls: {
          email: { setValue: (v: string) => void };
          password: { setValue: (v: string) => void };
        };
      };
      onSubmit: () => void;
    };
    comp.form.controls.email.setValue('  aria@brevik.test  ');
    comp.form.controls.password.setValue('Secret123');
    await fixture.whenStable();

    comp.onSubmit();
    comp.onSubmit(); // Blocked while loading
    expect(loginSpy).toHaveBeenCalledTimes(1);
    expect(loginSpy).toHaveBeenCalledWith({
      email: 'aria@brevik.test',
      password: 'Secret123',
    });

    pending$.next({
      token: 'x.y.z',
      type: 'Bearer',
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });
    pending$.complete();
    await fixture.whenStable();

    expect(toastSpy.success).toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalledWith('/account/profile');
  });

  it('rejects unsafe external returnUrl parameters and renders honest 401/network errors', async () => {
    const loginSpy = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'UNAUTHORIZED',
              status: 401,
              errorCode: 'INVALID_CREDENTIALS',
              message: 'Invalid email or password',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/auth/login',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        of({
          token: 'x.y.z',
          type: 'Bearer',
          userId: 10,
          email: 'aria@brevik.test',
          firstName: 'Aria',
          lastName: 'Kerr',
          role: 'CUSTOMER',
        }),
      );

    const { fixture, navSpy } = setup(loginSpy, 'https://evil.example/steal');
    await fixture.whenStable();

    const comp = fixture.componentInstance as unknown as {
      form: {
        controls: {
          email: { setValue: (v: string) => void };
          password: { setValue: (v: string) => void };
        };
      };
      onSubmit: () => void;
    };
    comp.form.controls.email.setValue('aria@brevik.test');
    comp.form.controls.password.setValue('WrongPass');
    comp.onSubmit();
    await fixture.whenStable();

    const alert = fixture.nativeElement.querySelector('[role="alert"]') as HTMLElement;
    expect(alert.textContent).toContain('Invalid email or password');

    comp.form.controls.password.setValue('CorrectPass');
    comp.onSubmit();
    await fixture.whenStable();
    expect(navSpy).toHaveBeenCalledWith('/');
  });
});
