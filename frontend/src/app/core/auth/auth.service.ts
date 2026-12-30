import { inject, Injectable } from '@angular/core';
import { defer, map, Observable, tap, timeout } from 'rxjs';
import { ToastService } from '../../shared/ui/toast/toast.service';
import { ApiClient } from '../api/api-client';
import { ApiResponse } from '../api/api-response.model';
import {
  AuthResponse,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UserProfile,
} from './auth.model';
import { AuthStore } from './auth.store';

/**
 * Gateway authentication and user profile facade bound to verified
 * `/api/auth/login`, `/api/auth/register`, and `/api/users/me` contracts.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(ApiClient);
  private readonly authStore = inject(AuthStore);
  private readonly toast = inject(ToastService);

  login(request: LoginRequest): Observable<AuthResponse> {
    return this.authenticate('/auth/login', request);
  }

  register(request: RegisterRequest): Observable<AuthResponse> {
    return this.authenticate('/auth/register', request);
  }

  getProfile(): Observable<UserProfile> {
    return this.syncProfile(this.api.get<UserProfile>('/users/me'));
  }

  updateProfile(request: UpdateProfileRequest): Observable<UserProfile> {
    return this.syncProfile(this.api.put<UserProfile>('/users/me', request));
  }

  logout(): void {
    // Subscribe before clearing the store so the trusted gateway interceptor captures this session.
    if (this.authStore.getValidToken()) {
      this.api.post<void>('/auth/logout', {}).pipe(timeout(10000)).subscribe({
        next: () => {
          if (this.authStore.isAnonymous()) {
            this.toast.info('Signed out', 'Your session has been closed.');
          }
        },
        error: (error) => {
          if (this.authStore.isAnonymous() && error?.status !== 401) {
            this.toast.warning('Signed out locally', 'Could not confirm sign-out on the server.');
          }
        },
      });
    }
    this.authStore.logout();
  }

  private authenticate(
    endpoint: '/auth/login' | '/auth/register',
    payload: LoginRequest | RegisterRequest,
  ): Observable<AuthResponse> {
    return defer(() => {
      const epoch = this.authStore.sessionEpoch();
      return this.api.post<AuthResponse>(endpoint, payload).pipe(
        map((res) => {
          if (!res.data) {
            throw new Error('Authentication response did not include session payload');
          }
          return res.data;
        }),
        tap((auth) => {
          if (this.authStore.sessionEpoch() !== epoch) {
            throw new Error('The sign-in request is no longer current');
          }
          if (!this.authStore.setAuthenticatedSession(auth)) {
            throw new Error('Received malformed or expired authentication token');
          }
        }),
      );
    });
  }

  private syncProfile(
    source$: Observable<ApiResponse<UserProfile>>,
  ): Observable<UserProfile> {
    return defer(() => {
      const epoch = this.authStore.sessionEpoch();
      return source$.pipe(
        map((res) => {
          if (!res.data) {
            throw new Error('Profile response did not include user data');
          }
          return res.data;
        }),
        tap((profile) => {
          if (this.authStore.sessionEpoch() === epoch) {
            this.authStore.updateUserProfile(profile);
          }
        }),
      );
    });
  }
}
