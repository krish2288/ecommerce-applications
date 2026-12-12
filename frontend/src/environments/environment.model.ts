/**
 * Typed environment configuration shared between production and development builds.
 * Keeping this interface in its own file prevents cyclic `fileReplacements` resolution.
 */
export interface AppEnvironment {
  readonly production: boolean;
  readonly apiGatewayUrl: string;
  readonly apiPrefix: string;
}
