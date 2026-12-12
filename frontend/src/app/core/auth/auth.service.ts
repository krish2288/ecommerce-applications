import { inject, Injectable } from '@angular/core';
import { map, Observable, tap } from 'rxjs';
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

  /**
   * Performs local logout without issuing server-side cart deletion or non-existent
   * backend logout calls.
   */
  logout(): void {
    this.authStore.logout();
  }

  private authenticate(
    endpoint: '/auth/login' | '/auth/register',
    payload: LoginRequest | RegisterRequest,
  ): Observable<AuthResponse> {
    return this.api.post<AuthResponse>(endpoint, payload).pipe(
      map((res) => {
        if (!res.data) {
          throw new Error('Authentication response did not include session payload');
        }
        return res.data;
      }),
      tap((auth) => {
        if (!this.authStore.setAuthenticatedSession(auth)) {
          throw new Error('Received malformed or expired authentication token');
        }
      }),
    );
  }

  private syncProfile(
    source$: Observable<ApiResponse<UserProfile>>,
  ): Observable<UserProfile> {
    return source$.pipe(
      map((res) => {
        if (!res.data) {
          throw new Error('Profile response did not include user data');
        }
        return res.data;
      }),
      tap((profile) => this.authStore.updateUserProfile(profile)),
    );
  }
}
