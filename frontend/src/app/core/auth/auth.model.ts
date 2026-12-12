export type UserRole = 'CUSTOMER' | 'ADMIN';

export type AuthStatus = 'initializing' | 'anonymous' | 'authenticated';

/**
 * Matches `UserDTO.LoginRequest` (`POST /api/auth/login`).
 */
export interface LoginRequest {
  readonly email: string;
  readonly password: string;
}

/**
 * Matches `UserDTO.RegisterRequest` (`POST /api/auth/register`).
 */
export interface RegisterRequest {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone?: string;
  readonly password: string;
}

/**
 * Matches `UserDTO.AuthResponse` returned by `/api/auth/login` (`200`) and `/api/auth/register` (`201`).
 */
export interface AuthResponse {
  readonly token: string;
  readonly type: string;
  readonly userId: number;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly role: UserRole | string;
}

/**
 * Matches `UserDTO` returned by `GET /api/users/me` and `PUT /api/users/me`.
 */
export interface UserProfile {
  readonly id: number;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string | null;
  readonly role: string;
  readonly status: string;
  readonly createdAt: string;
}

/**
 * Matches `UserDTO.UpdateRequest` (`PUT /api/users/me`).
 */
export interface UpdateProfileRequest {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly phone?: string;
}

export interface AuthUser {
  readonly userId: number;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly role: UserRole;
  readonly phone?: string | null;
  readonly status?: string;
}

export interface DecodedJwtClaims {
  readonly sub: string;
  readonly email: string;
  readonly role: UserRole;
  readonly exp: number;
  readonly iat: number | null;
}

export function normalizeUserRole(rawRole: string | null | undefined): UserRole | null {
  if (typeof rawRole !== 'string') {
    return null;
  }
  const normalized = rawRole.trim().toUpperCase();
  if (normalized === 'CUSTOMER' || normalized === 'ADMIN') {
    return normalized;
  }
  return null;
}
