/**
 * Verified REST response envelope matching backend `ApiResponse<T>` across
 * User, Catalog, Inventory, Order, Payment, and Notification services as well
 * as Gateway error responses.
 */
export interface ApiResponse<T = void> {
  readonly success: boolean;
  readonly message: string;
  readonly data: T | null;
  readonly errorCode?: string | null;
  readonly timestamp?: string;
  readonly path?: string;
  readonly requestId?: string;
}
