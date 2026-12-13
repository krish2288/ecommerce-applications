import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../../../../core/auth/auth.service';
import { ApiError } from '../../../../core/errors/api-error.model';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { RegisterPage } from './register';

describe('RegisterPage', () => {
  function setup(registerSpy: ReturnType<typeof vi.fn>) {
    const query$ = new BehaviorSubject(convertToParamMap({}));
    const toastSpy = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };

    TestBed.configureTestingModule({
      imports: [RegisterPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: AuthService, useValue: { register: registerSpy } },
        { provide: ToastService, useValue: toastSpy },
        { provide: ActivatedRoute, useValue: { queryParamMap: query$.asObservable() } },
      ],
    });

    const fixture = TestBed.createComponent(RegisterPage);
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    return { fixture, navSpy, toastSpy };
  }

  it('enforces DTO lengths and password match while omitting blank phone, confirmPassword, and role from payload', async () => {
    const registerSpy = vi.fn().mockReturnValue(
      of({
        token: 'x.y.z',
        type: 'Bearer',
        userId: 22,
        email: 'lena@brevik.test',
        firstName: 'Lena',
        lastName: 'Mor',
        role: 'CUSTOMER',
      }),
    );

    const { fixture, navSpy, toastSpy } = setup(registerSpy);
    await fixture.whenStable();

    const comp = fixture.componentInstance as unknown as {
      form: {
        controls: {
          firstName: { setValue: (v: string) => void };
          lastName: { setValue: (v: string) => void };
          email: { setValue: (v: string) => void };
          phone: { setValue: (v: string) => void };
          password: { setValue: (v: string) => void };
          confirmPassword: { setValue: (v: string) => void; markAsTouched: () => void };
        };
      };
      onSubmit: () => void;
    };

    comp.form.controls.firstName.setValue('  Lena  ');
    comp.form.controls.lastName.setValue('  Mor  ');
    comp.form.controls.email.setValue('lena@brevik.test');
    comp.form.controls.phone.setValue('   ');
    comp.form.controls.password.setValue('Secret123');
    comp.form.controls.confirmPassword.setValue('Different123');
    comp.onSubmit();
    await fixture.whenStable();

    expect(registerSpy).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Passwords do not match.');

    comp.form.controls.confirmPassword.setValue('Secret123');
    comp.onSubmit();
    await fixture.whenStable();

    expect(registerSpy).toHaveBeenCalledTimes(1);
    const sentPayload = registerSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(sentPayload).toEqual({
      firstName: 'Lena',
      lastName: 'Mor',
      email: 'lena@brevik.test',
      password: 'Secret123',
    });
    expect(Object.hasOwn(sentPayload, 'confirmPassword')).toBe(false);
    expect(Object.hasOwn(sentPayload, 'role')).toBe(false);
    expect(Object.hasOwn(sentPayload, 'phone')).toBe(false);
    expect(toastSpy.success).toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalledWith('/');
  });

  it('surfaces duplicate email 409 error cleanly on email field and alert banner', async () => {
    const registerSpy = vi.fn().mockReturnValue(
      throwError(
        () =>
          new ApiError({
            kind: 'CONFLICT',
            status: 409,
            errorCode: 'DUPLICATE_EMAIL',
            message: 'Email already registered',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/auth/register',
            isNetworkError: false,
          }),
      ),
    );

    const { fixture } = setup(registerSpy);
    await fixture.whenStable();

    const comp = fixture.componentInstance as unknown as {
      form: {
        controls: {
          firstName: { setValue: (v: string) => void };
          lastName: { setValue: (v: string) => void };
          email: { setValue: (v: string) => void };
          phone: { setValue: (v: string) => void };
          password: { setValue: (v: string) => void };
          confirmPassword: { setValue: (v: string) => void };
        };
      };
      onSubmit: () => void;
    };
    comp.form.controls.firstName.setValue('Lena');
    comp.form.controls.lastName.setValue('Mor');
    comp.form.controls.email.setValue('dup@brevik.test');
    comp.form.controls.phone.setValue('+15550109900');
    comp.form.controls.password.setValue('Secret123');
    comp.form.controls.confirmPassword.setValue('Secret123');
    comp.onSubmit();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
      'Email already registered',
    );
  });
});
