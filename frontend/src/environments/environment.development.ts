import type { AppEnvironment } from './environment.model';

/**
 * Local development configuration routing all API calls exclusively through
 * Spring Cloud API Gateway on port 8080.
 */
export const environment: AppEnvironment = {
  production: false,
  apiGatewayUrl: 'http://localhost:8080',
  apiPrefix: '/api',
};
