import { CatalogSortField, SortDirection } from '../../catalog/data/catalog-query.model';
import { CreateProductRequest, UpdateProductRequest } from '../../catalog/data/catalog-api.service';
import { ProductDto } from '../../catalog/data/product.model';

export const DEFAULT_ADMIN_PRODUCT_PAGE_SIZE = 10;
export const ADMIN_PRODUCT_PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

export const ADMIN_PRODUCT_SKU_MAX_LENGTH = 50;
export const ADMIN_PRODUCT_NAME_MAX_LENGTH = 200;
export const ADMIN_PRODUCT_BRAND_MAX_LENGTH = 100;
export const ADMIN_PRODUCT_IMAGE_URL_MAX_LENGTH = 500;
export const ADMIN_PRODUCT_PRICE_MIN = 0.01;
export const ADMIN_PRODUCT_PRICE_MAX = 99999999.99;
export const ADMIN_PRODUCT_DISCOUNT_MIN = 0;
export const ADMIN_PRODUCT_DISCOUNT_MAX = 100;

export interface AdminProductQuery {
  readonly q: string;
  readonly categoryId: number | null;
  readonly brand: string | null;
  readonly minPrice: number | null;
  readonly maxPrice: number | null;
  readonly page: number;
  readonly size: number;
  readonly sortBy: CatalogSortField;
  readonly sortDir: SortDirection;
}

export interface ParsedAdminProductQuery {
  readonly query: AdminProductQuery;
  readonly needsNormalization: boolean;
}

export interface ProductPricePreview {
  readonly valid: boolean;
  readonly basePrice: number | null;
  readonly discountPercentage: number | null;
  readonly finalPrice: number | null;
}

export interface ImageUrlValidationResult {
  readonly valid: boolean;
  readonly normalizedUrl: string | null;
  readonly error: string | null;
  readonly isDisallowedHost: boolean;
}

export type AdminProductDrawerMode = 'closed' | 'create' | 'edit';
export type AdminProductMutationKind = 'create' | 'update' | 'deactivate';
export type AdminProductAmbiguousResolution =
  | 'unresolved'
  | 'confirmed'
  | 'sku-mismatch'
  | 'not-applied'
  | 'inactive-conflict'
  | 'not-found';

export interface AdminProductAmbiguousState {
  readonly kind: AdminProductMutationKind;
  readonly productId: number | null;
  readonly sku: string | null;
  readonly message: string;
  readonly submittedCreate: CreateProductRequest | null;
  readonly submittedUpdate: UpdateProductRequest | null;
  readonly reconciled: boolean;
  readonly resolutionStatus: AdminProductAmbiguousResolution;
  readonly allowRetry: boolean;
  readonly resolutionNote: string | null;
}

export interface AdminProductConflictState {
  readonly productId: number;
  readonly latestProduct: ProductDto;
  readonly message: string;
}
