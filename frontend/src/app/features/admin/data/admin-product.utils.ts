import { Params } from '@angular/router';
import { CreateProductRequest, UpdateProductRequest } from '../../catalog/data/catalog-api.service';
import {
  CATALOG_SORT_FIELDS,
  CatalogSortField,
  SortDirection,
} from '../../catalog/data/catalog-query.model';
import { isDisallowedPlaceholderOrPrototypeUrl, ProductDto } from '../../catalog/data/product.model';
import {
  ADMIN_PRODUCT_DISCOUNT_MAX,
  ADMIN_PRODUCT_DISCOUNT_MIN,
  ADMIN_PRODUCT_IMAGE_URL_MAX_LENGTH,
  ADMIN_PRODUCT_PAGE_SIZE_OPTIONS,
  ADMIN_PRODUCT_PRICE_MAX,
  ADMIN_PRODUCT_PRICE_MIN,
  AdminProductQuery,
  DEFAULT_ADMIN_PRODUCT_PAGE_SIZE,
  ImageUrlValidationResult,
  ParsedAdminProductQuery,
  ProductPricePreview,
} from './admin-product.model';

const ALLOWED_PARAM_KEYS = new Set([
  'q',
  'categoryId',
  'brand',
  'minPrice',
  'maxPrice',
  'page',
  'size',
  'sortBy',
  'sortDir',
]);

const SORT_FIELD_SET = new Set<string>(CATALOG_SORT_FIELDS);
const PAGE_SIZE_SET = new Set<number>(ADMIN_PRODUCT_PAGE_SIZE_OPTIONS);
const MAX_KEYWORD_LENGTH = 120;
const MAX_BRAND_LENGTH = 100;

export function createDefaultAdminProductQuery(): AdminProductQuery {
  return {
    q: '',
    categoryId: null,
    brand: null,
    minPrice: null,
    maxPrice: null,
    page: 0,
    size: DEFAULT_ADMIN_PRODUCT_PAGE_SIZE,
    sortBy: 'createdAt',
    sortDir: 'desc',
  };
}

function readScalar(
  params: Record<string, unknown>,
  key: string,
): { readonly raw: string | null; readonly invalid: boolean } {
  if (!(key in params)) {
    return { raw: null, invalid: false };
  }
  const value = params[key];
  if (Array.isArray(value)) {
    return { raw: value.length > 0 ? String(value[0]) : null, invalid: true };
  }
  if (value === null || value === undefined) {
    return { raw: null, invalid: true };
  }
  return { raw: String(value), invalid: false };
}

function parsePositiveSafeInt(raw: string | null): number | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseNonNegativeSafeInt(raw: string | null): number | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parsePriceFilterParam(raw: string | null): number | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > ADMIN_PRODUCT_PRICE_MAX) {
    return null;
  }
  return Math.round(parsed * 100) / 100;
}

/**
 * Parses `/admin/products` route query params.
 * Because backend `/api/products/search` does not accept filter or sort parameters,
 * when `q` is active any co-supplied filters or non-default sorting are cleared during normalization.
 */
export function parseAdminProductQueryParams(params: Params): ParsedAdminProductQuery {
  const defaults = createDefaultAdminProductQuery();
  let needsNormalization = Object.keys(params).some((key) => !ALLOWED_PARAM_KEYS.has(key));

  const qEntry = readScalar(params, 'q');
  const trimmedQ = qEntry.raw?.trim() ?? '';
  const q = trimmedQ.length > MAX_KEYWORD_LENGTH ? trimmedQ.slice(0, MAX_KEYWORD_LENGTH) : trimmedQ;
  if (qEntry.invalid || (qEntry.raw !== null && q !== qEntry.raw)) {
    needsNormalization = true;
  }

  const pageEntry = readScalar(params, 'page');
  const parsedPage = parseNonNegativeSafeInt(pageEntry.raw);
  const page = parsedPage ?? defaults.page;
  if (
    pageEntry.invalid ||
    (pageEntry.raw !== null && parsedPage === null) ||
    (pageEntry.raw !== null && page === 0)
  ) {
    needsNormalization = true;
  }

  const sizeEntry = readScalar(params, 'size');
  const parsedSize = parsePositiveSafeInt(sizeEntry.raw);
  const size = parsedSize !== null && PAGE_SIZE_SET.has(parsedSize) ? parsedSize : defaults.size;
  if (
    sizeEntry.invalid ||
    (sizeEntry.raw !== null && (parsedSize === null || !PAGE_SIZE_SET.has(parsedSize))) ||
    (sizeEntry.raw !== null && size === defaults.size)
  ) {
    needsNormalization = true;
  }

  if (q) {
    if (
      'categoryId' in params ||
      'brand' in params ||
      'minPrice' in params ||
      'maxPrice' in params ||
      'sortBy' in params ||
      'sortDir' in params
    ) {
      needsNormalization = true;
    }
    return {
      query: { ...defaults, q, page, size },
      needsNormalization,
    };
  }

  const catEntry = readScalar(params, 'categoryId');
  const parsedCat = parsePositiveSafeInt(catEntry.raw);
  const categoryId = parsedCat ?? null;
  if (catEntry.invalid || (catEntry.raw !== null && categoryId === null)) {
    needsNormalization = true;
  }

  const brandEntry = readScalar(params, 'brand');
  const trimmedBrand = brandEntry.raw?.trim() ?? '';
  const brand = trimmedBrand
    ? trimmedBrand.length > MAX_BRAND_LENGTH
      ? trimmedBrand.slice(0, MAX_BRAND_LENGTH)
      : trimmedBrand
    : null;
  if (brandEntry.invalid || (brandEntry.raw !== null && brand !== brandEntry.raw)) {
    needsNormalization = true;
  }

  const minEntry = readScalar(params, 'minPrice');
  const maxEntry = readScalar(params, 'maxPrice');
  let minPrice = parsePriceFilterParam(minEntry.raw);
  let maxPrice = parsePriceFilterParam(maxEntry.raw);
  if (minEntry.invalid || (minEntry.raw !== null && minPrice === null)) {
    needsNormalization = true;
  }
  if (maxEntry.invalid || (maxEntry.raw !== null && maxPrice === null)) {
    needsNormalization = true;
  }
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    minPrice = null;
    maxPrice = null;
    needsNormalization = true;
  }

  const sortByEntry = readScalar(params, 'sortBy');
  const sortDirEntry = readScalar(params, 'sortDir');
  const rawSortBy = sortByEntry.raw?.trim() ?? null;
  const rawSortDir = sortDirEntry.raw?.trim().toLowerCase() ?? null;

  const sortBy: CatalogSortField =
    rawSortBy && SORT_FIELD_SET.has(rawSortBy)
      ? (rawSortBy as CatalogSortField)
      : defaults.sortBy;
  const sortDir: SortDirection =
    rawSortDir === 'asc' || rawSortDir === 'desc' ? rawSortDir : defaults.sortDir;

  if (
    sortByEntry.invalid ||
    sortDirEntry.invalid ||
    (rawSortBy !== null && !SORT_FIELD_SET.has(rawSortBy)) ||
    (rawSortDir !== null && rawSortDir !== 'asc' && rawSortDir !== 'desc') ||
    (sortByEntry.raw !== null && sortBy === defaults.sortBy && sortDir === defaults.sortDir)
  ) {
    needsNormalization = true;
  }

  return {
    query: { q: '', categoryId, brand, minPrice, maxPrice, page, size, sortBy, sortDir },
    needsNormalization,
  };
}

export function serializeAdminProductQueryParams(query: AdminProductQuery): Params {
  const out: Record<string, string> = {};
  const q = query.q.trim();
  if (q) {
    out['q'] = q;
  } else {
    if (query.categoryId !== null && Number.isSafeInteger(query.categoryId) && query.categoryId > 0) {
      out['categoryId'] = String(query.categoryId);
    }
    const brand = query.brand?.trim();
    if (brand) {
      out['brand'] = brand;
    }
    if (query.minPrice !== null) {
      out['minPrice'] = String(query.minPrice);
    }
    if (query.maxPrice !== null) {
      out['maxPrice'] = String(query.maxPrice);
    }
    if (query.sortBy !== 'createdAt' || query.sortDir !== 'desc') {
      out['sortBy'] = query.sortBy;
      out['sortDir'] = query.sortDir;
    }
  }
  if (query.page > 0) {
    out['page'] = String(query.page);
  }
  if (query.size !== DEFAULT_ADMIN_PRODUCT_PAGE_SIZE) {
    out['size'] = String(query.size);
  }
  return out;
}

export function hasActiveAdminProductFilters(query: AdminProductQuery): boolean {
  return (
    query.q.trim().length > 0 ||
    query.categoryId !== null ||
    Boolean(query.brand?.trim()) ||
    query.minPrice !== null ||
    query.maxPrice !== null ||
    query.sortBy !== 'createdAt' ||
    query.sortDir !== 'desc'
  );
}

/**
 * Parses monetary inputs strictly matching `@Digits(integer = 8, fraction = 2)` and `[0.01, 99999999.99]`.
 */
export function parseStrictProductPrice(raw: unknown): number | null {
  const str = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!str || !/^\d{1,8}(\.\d{1,2})?$/.test(str)) {
    return null;
  }
  const value = Number(str);
  if (!Number.isFinite(value) || value < ADMIN_PRODUCT_PRICE_MIN || value > ADMIN_PRODUCT_PRICE_MAX) {
    return null;
  }
  return Math.round(value * 100) / 100;
}

/**
 * Parses discount percentages strictly matching `@Digits(integer = 3, fraction = 2)` and `[0.00, 100.00]`.
 */
export function parseStrictDiscountPercentage(raw: unknown): number | null {
  const str = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (str === '') {
    return 0;
  }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(str)) {
    return null;
  }
  const value = Number(str);
  if (
    !Number.isFinite(value) ||
    value < ADMIN_PRODUCT_DISCOUNT_MIN ||
    value > ADMIN_PRODUCT_DISCOUNT_MAX
  ) {
    return null;
  }
  return Math.round(value * 100) / 100;
}

/**
 * Mirrors `Product.calculateFinalPrice()` (`price - roundHalfUp(price * discount / 100, 2)`).
 * Integer-cents + basis-points arithmetic avoids binary floating-point rounding drift.
 */
export function calculateFinalPricePreview(rawPrice: unknown, rawDiscount: unknown): ProductPricePreview {
  const basePrice = parseStrictProductPrice(rawPrice);
  const discountPercentage = parseStrictDiscountPercentage(rawDiscount);
  if (basePrice === null || discountPercentage === null) {
    return { valid: false, basePrice, discountPercentage, finalPrice: null };
  }

  const priceCents = Math.round(basePrice * 100);
  const discountBp = Math.round(discountPercentage * 100);
  const discountCents = Math.floor((priceCents * discountBp + 5000) / 10000);
  const finalPrice = Math.max(0, priceCents - discountCents) / 100;

  return { valid: true, basePrice, discountPercentage, finalPrice };
}

/**
 * Enforces safe internal `/images/...` or `http(s)://...` schemes and rejects prototype/script URLs.
 */
export function validateProductImageUrl(raw: unknown): ImageUrlValidationResult {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    return { valid: true, normalizedUrl: null, error: null, isDisallowedHost: false };
  }
  if (value.length > ADMIN_PRODUCT_IMAGE_URL_MAX_LENGTH) {
    return {
      valid: false,
      normalizedUrl: null,
      error: `Image URL must not exceed ${ADMIN_PRODUCT_IMAGE_URL_MAX_LENGTH} characters.`,
      isDisallowedHost: false,
    };
  }
  if (isDisallowedPlaceholderOrPrototypeUrl(value)) {
    return {
      valid: false,
      normalizedUrl: null,
      error: 'Placeholder or ephemeral prototype CDN URLs are disallowed.',
      isDisallowedHost: true,
    };
  }
  if (value.startsWith('/images/')) {
    return { valid: true, normalizedUrl: value, error: null, isDisallowedHost: false };
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        valid: false,
        normalizedUrl: null,
        error: 'Only relative /images/ paths or http(s):// image URLs are allowed.',
        isDisallowedHost: false,
      };
    }
    return { valid: true, normalizedUrl: value, error: null, isDisallowedHost: false };
  } catch {
    return {
      valid: false,
      normalizedUrl: null,
      error: 'Enter a valid http(s):// URL or /images/... path.',
      isDisallowedHost: false,
    };
  }
}

export function normalizeBrandValue(value: string | null | undefined): string {
  return value?.trim() ?? '';
}

export function normalizeTextField(value: string | null | undefined): string {
  return value ?? '';
}

/**
 * Compares tracked editable ProductDTO fields between the snapshot initially loaded into the
 * Edit drawer and a fresh server read before dispatching `PUT /api/products/{id}`.
 */
export function detectProductSnapshotConflict(
  baseline: ProductDto,
  latest: ProductDto,
): boolean {
  return (
    baseline.name !== latest.name ||
    normalizeTextField(baseline.description) !== normalizeTextField(latest.description) ||
    baseline.categoryId !== latest.categoryId ||
    normalizeBrandValue(baseline.brand) !== normalizeBrandValue(latest.brand) ||
    baseline.price !== latest.price ||
    baseline.discountPercentage !== latest.discountPercentage ||
    normalizeBrandValue(baseline.imageUrl) !== normalizeBrandValue(latest.imageUrl) ||
    baseline.status !== latest.status
  );
}

export function isValidProductDto(raw: unknown): raw is ProductDto {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const p = raw as Partial<ProductDto>;
  return (
    typeof p.id === 'number' &&
    Number.isSafeInteger(p.id) &&
    p.id > 0 &&
    typeof p.sku === 'string' &&
    p.sku.trim().length > 0 &&
    typeof p.name === 'string' &&
    p.name.trim().length > 0 &&
    typeof p.categoryId === 'number' &&
    Number.isSafeInteger(p.categoryId) &&
    p.categoryId > 0 &&
    typeof p.price === 'number' &&
    Number.isFinite(p.price) &&
    typeof p.discountPercentage === 'number' &&
    Number.isFinite(p.discountPercentage) &&
    typeof p.finalPrice === 'number' &&
    Number.isFinite(p.finalPrice) &&
    typeof p.status === 'string' &&
    p.status.trim().length > 0
  );
}

/**
 * Verifies both normalized SKU AND submitted create attributes so an unrelated
 * or pre-existing record sharing the SKU is never mistaken for confirmed creation.
 */
export function doesProductMatchCreateRequest(
  product: ProductDto,
  submitted: CreateProductRequest,
): boolean {
  return (
    String(product.status).toUpperCase() === 'ACTIVE' &&
    product.sku.trim().toUpperCase() === submitted.sku.trim().toUpperCase() &&
    product.name.trim() === submitted.name.trim() &&
    product.categoryId === submitted.categoryId &&
    normalizeBrandValue(product.brand) === normalizeBrandValue(submitted.brand) &&
    normalizeTextField(product.description).trim() === normalizeTextField(submitted.description).trim() &&
    Math.round(product.price * 100) === Math.round(submitted.price * 100) &&
    Math.round((product.discountPercentage ?? 0) * 100) === Math.round(submitted.discountPercentage * 100) &&
    normalizeBrandValue(product.imageUrl) === normalizeBrandValue(submitted.imageUrl)
  );
}

/**
 * Verifies an authoritative server record reflects all submitted update attributes
 * while remaining ACTIVE.
 */
export function doesProductMatchUpdateRequest(
  product: ProductDto,
  submitted: UpdateProductRequest,
): boolean {
  return (
    String(product.status).toUpperCase() === 'ACTIVE' &&
    (submitted.name === undefined || product.name.trim() === submitted.name.trim()) &&
    (submitted.categoryId === undefined || product.categoryId === submitted.categoryId) &&
    (submitted.brand === undefined ||
      normalizeBrandValue(product.brand) === normalizeBrandValue(submitted.brand)) &&
    (submitted.description === undefined ||
      normalizeTextField(product.description).trim() ===
        normalizeTextField(submitted.description).trim()) &&
    (submitted.price === undefined ||
      Math.round(product.price * 100) === Math.round(submitted.price * 100)) &&
    (submitted.discountPercentage === undefined ||
      Math.round((product.discountPercentage ?? 0) * 100) ===
        Math.round(submitted.discountPercentage * 100)) &&
    (submitted.imageUrl === undefined ||
      normalizeBrandValue(product.imageUrl) === normalizeBrandValue(submitted.imageUrl))
  );
}
