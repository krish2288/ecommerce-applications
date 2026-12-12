import type { AppEnvironment } from './environment.model';

export type { AppEnvironment } from './environment.model';

/**
 * Production / deployment build configuration defaults.
 *
 * Deployment assumes the API Gateway is mounted on the same origin under `/api`
 * (or overridden at bootstrap via `provideApiGatewayConfig` / build-time file replacement).
 * Never embed secrets, credentials, or invented production domains here.
 */
export const environment: AppEnvironment = {
  production: true,
  apiGatewayUrl: '',
  apiPrefix: '/api',
};
