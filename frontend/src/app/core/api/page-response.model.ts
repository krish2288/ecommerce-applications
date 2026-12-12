/**
 * Verified Spring Data `Page<T>` structure serialized inside `ApiResponse<PageResponse<T>>`.
 */
export interface PageResponse<T> {
  readonly content: readonly T[];
  readonly totalElements: number;
  readonly totalPages: number;
  readonly size: number;
  readonly number: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly empty: boolean;
  readonly numberOfElements?: number;
}
