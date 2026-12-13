import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser, UserProfile } from '../../../../core/auth/auth.model';
import { AuthService } from '../../../../core/auth/auth.service';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../../shared/ui/toast/toast.service';
import { ProfilePage } from './profile';

describe('ProfilePage', () => {
  function setup(options?: {
    initialProfile?: UserProfile;
    failInitialLoad?: boolean;
    confirmDiscard?: boolean;
  }) {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const endReasonSig = signal<'logout' | 'expired' | null>(null);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });

    const baseProfile: UserProfile = options?.initialProfile ?? {
      id: 10,
      firstName: 'Aria',
      lastName: 'Kerr',
      email: 'aria@brevik.test',
      phone: '+15550109900',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      createdAt: '2026-03-10T08:00:00Z',
    };

    const getProfile = options?.failInitialLoad
      ? vi
          .fn()
          .mockReturnValueOnce(
            throwError(
              () =>
                new ApiError({
                  kind: 'GATEWAY',
                  status: 503,
                  errorCode: null,
                  message: 'User service temporarily unavailable',
                  fieldErrors: null,
                  requestId: null,
                  timestamp: null,
                  path: '/users/me',
                  isNetworkError: false,
                }),
            ),
          )
          .mockReturnValueOnce(of(baseProfile))
      : vi.fn().mockReturnValue(of(baseProfile));

    const updateProfile = vi.fn().mockImplementation((req) =>
      of({
        ...baseProfile,
        firstName: req.firstName ?? baseProfile.firstName,
        lastName: req.lastName ?? baseProfile.lastName,
        phone: req.phone ?? baseProfile.phone,
      }),
    );

    const confirmSpy = vi.fn().mockReturnValue(of(options?.confirmDiscard ?? true));
    const toastSpy = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() };

    TestBed.configureTestingModule({
      imports: [ProfilePage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: AuthService, useValue: { getProfile, updateProfile } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAnonymous: computed(() => !isAuthSig()),
            isAdmin: computed(() => userSig()?.role === 'ADMIN'),
            sessionEpoch: epochSig.asReadonly(),
            sessionEndReason: endReasonSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy } },
        { provide: ToastService, useValue: toastSpy },
      ],
    });

    const fixture = TestBed.createComponent(ProfilePage);
    return { fixture, getProfile, updateProfile, confirmSpy, toastSpy, isAuthSig, endReasonSig };
  }

  it('loads profile details, retries after transient failure, and saves validated edits', async () => {
    const { fixture, getProfile, updateProfile, toastSpy } = setup({ failInitialLoad: true });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('User service temporarily unavailable');

    const retryBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry'),
    ) as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();

    expect(getProfile).toHaveBeenCalledTimes(2);
    expect(el.textContent).toContain('Customer');
    expect(el.textContent).toContain('ACTIVE');
    expect(el.querySelector('a[href="/admin"]')).toBeNull();

    const comp = fixture.componentInstance as unknown as {
      form: {
        markAsDirty: () => void;
        controls: {
          firstName: { setValue: (v: string) => void; markAsDirty: () => void };
        };
      };
      onSubmit: () => void;
    };
    comp.form.controls.firstName.setValue('  Elena  ');
    comp.form.controls.firstName.markAsDirty();
    comp.form.markAsDirty();
    await fixture.whenStable();

    comp.onSubmit();
    await fixture.whenStable();

    expect(updateProfile).toHaveBeenCalledWith({
      firstName: 'Elena',
      lastName: 'Kerr',
      phone: '+15550109900',
    });
    expect(toastSpy.success).toHaveBeenCalled();
  });

  it('confirms discarding unsaved changes and reverts form values without saving', async () => {
    const { fixture, updateProfile, confirmSpy } = setup({ confirmDiscard: true });
    await fixture.whenStable();

    const comp = fixture.componentInstance as unknown as {
      form: {
        dirty: boolean;
        markAsDirty: () => void;
        controls: {
          lastName: { value: string; setValue: (v: string) => void; markAsDirty: () => void };
        };
      };
      discardChanges: () => void;
    };

    comp.form.controls.lastName.setValue('Modified');
    comp.form.controls.lastName.markAsDirty();
    comp.form.markAsDirty();
    await fixture.whenStable();

    comp.discardChanges();
    await fixture.whenStable();

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(updateProfile).not.toHaveBeenCalled();
    expect(comp.form.controls.lastName.value).toBe('Kerr');
    expect(comp.form.dirty).toBe(false);
  });

  it('prompts re-authentication only on unexpected session expiry, never on explicit logout', async () => {
    const { fixture, toastSpy, isAuthSig, endReasonSig } = setup();
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    await fixture.whenStable();

    endReasonSig.set('logout');
    isAuthSig.set(false);
    await fixture.whenStable();
    expect(navSpy).not.toHaveBeenCalled();
    expect(toastSpy.warning).not.toHaveBeenCalled();

    isAuthSig.set(true);
    endReasonSig.set(null);
    await fixture.whenStable();

    endReasonSig.set('expired');
    isAuthSig.set(false);
    await fixture.whenStable();
    expect(toastSpy.warning).toHaveBeenCalled();
    expect(navSpy).toHaveBeenCalledWith(['/auth/login'], {
      queryParams: { returnUrl: '/account/profile' },
    });
  });
});
