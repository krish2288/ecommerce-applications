import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { AuthUser, UserProfile } from '../../../core/auth/auth.model';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { ApiError } from '../../../core/errors/api-error.model';
import { ProfileStore } from './profile.store';

describe('ProfileStore', () => {
  function setup(authServiceMock: {
    getProfile: ReturnType<typeof vi.fn>;
    updateProfile: ReturnType<typeof vi.fn>;
  }) {
    const isAuthSig = signal(false);
    const epochSig = signal(0);
    const userSig = signal<AuthUser | null>(null);

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: AuthService, useValue: authServiceMock },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
      ],
    });

    const store = TestBed.inject(ProfileStore);
    return { store, isAuthSig, epochSig, userSig };
  }

  it('ignores stale GET /users/me responses when session epoch switches and clears state on logout', () => {
    const first$ = new Subject<UserProfile>();
    const second$ = new Subject<UserProfile>();
    const getProfile = vi
      .fn()
      .mockReturnValueOnce(first$.asObservable())
      .mockReturnValueOnce(second$.asObservable());

    const { store, isAuthSig, epochSig, userSig } = setup({
      getProfile,
      updateProfile: vi.fn(),
    });

    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'a@brevik.test',
      firstName: 'Ava',
      lastName: 'Rao',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    store.loadProfile();
    expect(store.isLoading()).toBe(true);

    // Switch user before first$ resolves
    epochSig.set(2);
    userSig.set({
      userId: 20,
      email: 'b@brevik.test',
      firstName: 'Ben',
      lastName: 'Lin',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();
    expect(store.profile()).toBeNull();

    first$.next({
      id: 10,
      firstName: 'Ava',
      lastName: 'Rao',
      email: 'a@brevik.test',
      phone: null,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00Z',
    });
    expect(store.profile()).toBeNull();

    store.loadProfile();
    second$.next({
      id: 20,
      firstName: 'Ben',
      lastName: 'Lin',
      email: 'b@brevik.test',
      phone: '+15550109900',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      createdAt: '2026-01-02T00:00:00Z',
    });
    expect(store.status()).toBe('loaded');
    expect(store.profile()?.id).toBe(20);

    // Logout clears state
    isAuthSig.set(false);
    epochSig.set(3);
    userSig.set(null);
    TestBed.flushEffects();

    expect(store.status()).toBe('idle');
    expect(store.profile()).toBeNull();
  });

  it('captures field-level validation errors on updateProfile failure and recovers on valid update', () => {
    const getProfile = vi.fn().mockReturnValue(
      of({
        id: 10,
        firstName: 'Ava',
        lastName: 'Rao',
        email: 'a@brevik.test',
        phone: null,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        createdAt: '2026-01-01T00:00:00Z',
      }),
    );
    const updateProfile = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'VALIDATION',
              status: 400,
              errorCode: 'VALIDATION_ERROR',
              message: 'Validation failed',
              fieldErrors: { phone: 'Phone must be 10-20 characters' },
              requestId: null,
              timestamp: null,
              path: '/users/me',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        of({
          id: 10,
          firstName: 'Aria',
          lastName: 'Rao',
          email: 'a@brevik.test',
          phone: '+15550109901',
          role: 'CUSTOMER',
          status: 'ACTIVE',
          createdAt: '2026-01-01T00:00:00Z',
        }),
      );

    const { store, isAuthSig, epochSig, userSig } = setup({ getProfile, updateProfile });
    isAuthSig.set(true);
    epochSig.set(1);
    userSig.set({
      userId: 10,
      email: 'a@brevik.test',
      firstName: 'Ava',
      lastName: 'Rao',
      role: 'CUSTOMER',
    });
    TestBed.flushEffects();

    store.loadProfile();
    store.updateProfile({ firstName: 'Aria', lastName: 'Rao', phone: '123' }).subscribe({
      error: () => undefined,
    });

    expect(store.saving()).toBe(false);
    expect(store.saveError()).toBe('Validation failed');
    expect(store.fieldErrors()['phone']).toBe('Phone must be 10-20 characters');

    let updatedName = '';
    store
      .updateProfile({ firstName: 'Aria', lastName: 'Rao', phone: '+15550109901' })
      .subscribe((p) => {
        updatedName = p.firstName;
      });
    expect(updatedName).toBe('Aria');
    expect(store.saveError()).toBeNull();
    expect(store.profile()?.phone).toBe('+15550109901');
  });
});
