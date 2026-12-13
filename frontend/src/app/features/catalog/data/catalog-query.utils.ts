import { Params } from '@angular/router';
import {
  CATALOG_PAGE_SIZE_OPTIONS,
  CATALOG_SORT_FIELDS,
  CatalogQuery,
  CatalogSearchQuery,
  CatalogSortField,
  DEFAULT_CATALOG_PAGE_SIZE,
  ParsedQueryResult,
  SortDirection,
} from './catalog-query.model';

const ALLOWED_CATALOG_PARAM_KEYS = new Set([
  'categoryId',
  'brand',
  'minPrice',
  'maxPrice',
  'page',
  'size',
  'sortBy',
  'sortDir',
]);

const ALLOWED_SEARCH_PARAM_KEYS = new Set(['q', 'page', 'size']);
const SORT_FIELD_SET = new Set<string>(CATALOG_SORT_FIELDS);
const PAGE_SIZE_SET = new Set<number>(CATALOG_PAGE_SIZE_OPTIONS);
const MAX_BRAND_LENGTH = 100;
const MAX_KEYWORD_LENGTH = 120;

export interface PriceValidationResult {
  readonly valid: boolean;
  readonly minPrice: number | null;
  readonly maxPrice: number | null;
  readonly error: string | null;
}

function readScalarParam(
  params: Record<string, unknown>,
  key: string,
): { readonly raw: string | null; readonly invalidShape: boolean } {
  if (!(key in params)) {
    return { raw: null, invalidShape: false };
  }
  const value = params[key];
  if (Array.isArray(value)) {
    const first = value.length > 0 ? String(value[0]) : null;
    return { raw: first, invalidShape: true };
  }
  if (value === null || value === undefined) {
    return { raw: null, invalidShape: true };
  }
  return { raw: String(value), invalidShape: false };
}

function parsePositiveInteger(raw: string | null): number | null {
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

function parseNonNegativeInteger(raw: string | null): number | null {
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

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseNonNegativeFinitePrice(raw: string | null): number | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(\.\d{1,4})?$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return roundCurrency(parsed);
}

/**
 * Validates interactive min/max price draft string inputs cleanly before URL navigation or API dispatch.
 */
export function validatePriceBounds(minRaw: string, maxRaw: string): PriceValidationResult {
  const minTrim = minRaw.trim();
  const maxTrim = maxRaw.trim();

  let minPrice: number | null = null;
  if (minTrim) {
    const parsedMin = Number(minTrim);
    if (!Number.isFinite(parsedMin) || parsedMin < 0 || !/^-?\d+(\.\d{1,2})?$/.test(minTrim)) {
      return {
        valid: false,
        minPrice: null,
        maxPrice: null,
        error: 'Minimum price must be a non-negative dollar amount (up to 2 decimals).',
      };
    }
    minPrice = roundCurrency(parsedMin);
  }

  let maxPrice: number | null = null;
  if (maxTrim) {
    const parsedMax = Number(maxTrim);
    if (!Number.isFinite(parsedMax) || parsedMax < 0 || !/^-?\d+(\.\d{1,2})?$/.test(maxTrim)) {
      return {
        valid: false,
        minPrice: null,
        maxPrice: null,
        error: 'Maximum price must be a non-negative dollar amount (up to 2 decimals).',
      };
    }
    maxPrice = roundCurrency(parsedMax);
  }

  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    return {
      valid: false,
      minPrice,
      maxPrice,
      error: 'Minimum price cannot exceed maximum price.',
    };
  }

  return { valid: true, minPrice, maxPrice, error: null };
}

export function parseCatalogQuery(
  rawParams: Record<string, unknown>,
): ParsedQueryResult<CatalogQuery> {
  let needsNormalization = Object.keys(rawParams).some(
    (key) => !ALLOWED_CATALOG_PARAM_KEYS.has(key),
  );

  // categoryId
  const catParam = readScalarParam(rawParams, 'categoryId');
  needsNormalization ||= catParam.invalidShape;
  const categoryId = parsePositiveInteger(catParam.raw);
  if (catParam.raw !== null && categoryId === null) {
    needsNormalization = true;
  }

  // brand
  const brandParam = readScalarParam(rawParams, 'brand');
  needsNormalization ||= brandParam.invalidShape;
  let brand: string | null = null;
  if (brandParam.raw !== null) {
    const trimmed = brandParam.raw.trim().slice(0, MAX_BRAND_LENGTH);
    if (!trimmed) {
      needsNormalization = true;
    } else {
      brand = trimmed;
      if (trimmed !== brandParam.raw) {
        needsNormalization = true;
      }
    }
  }

  // price range (finalPrice)
  const minParam = readScalarParam(rawParams, 'minPrice');
  const maxParam = readScalarParam(rawParams, 'maxPrice');
  needsNormalization ||= minParam.invalidShape || maxParam.invalidShape;
  let minPrice = parseNonNegativeFinitePrice(minParam.raw);
  let maxPrice = parseNonNegativeFinitePrice(maxParam.raw);
  if ((minParam.raw !== null && minPrice === null) || (maxParam.raw !== null && maxPrice === null)) {
    needsNormalization = true;
  }
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    minPrice = null;
    maxPrice = null;
    needsNormalization = true;
  }

  // page
  const pageParam = readScalarParam(rawParams, 'page');
  needsNormalization ||= pageParam.invalidShape;
  const parsedPage = parseNonNegativeInteger(pageParam.raw);
  if (pageParam.raw !== null && parsedPage === null) {
    needsNormalization = true;
  }
  const page = parsedPage ?? 0;

  // size
  const sizeParam = readScalarParam(rawParams, 'size');
  needsNormalization ||= sizeParam.invalidShape;
  const parsedSize = parsePositiveInteger(sizeParam.raw);
  const size = parsedSize !== null && PAGE_SIZE_SET.has(parsedSize) ? parsedSize : DEFAULT_CATALOG_PAGE_SIZE;
  if (sizeParam.raw !== null && (parsedSize === null || !PAGE_SIZE_SET.has(parsedSize))) {
    needsNormalization = true;
  }

  // sortBy
  const sortByParam = readScalarParam(rawParams, 'sortBy');
  needsNormalization ||= sortByParam.invalidShape;
  let sortBy: CatalogSortField = 'createdAt';
  if (sortByParam.raw !== null) {
    const trimmedSort = sortByParam.raw.trim();
    if (SORT_FIELD_SET.has(trimmedSort)) {
      sortBy = trimmedSort as CatalogSortField;
      if (trimmedSort !== sortByParam.raw) {
        needsNormalization = true;
      }
    } else {
      needsNormalization = true;
    }
  }

  // sortDir
  const sortDirParam = readScalarParam(rawParams, 'sortDir');
  needsNormalization ||= sortDirParam.invalidShape;
  let sortDir: SortDirection = 'desc';
  if (sortDirParam.raw !== null) {
    const lowerDir = sortDirParam.raw.trim().toLowerCase();
    if (lowerDir === 'asc' || lowerDir === 'desc') {
      sortDir = lowerDir;
      if (sortDirParam.raw !== lowerDir) {
        needsNormalization = true;
      }
    } else {
      needsNormalization = true;
    }
  }

  return {
    query: {
      categoryId,
      brand,
      minPrice,
      maxPrice,
      page,
      size,
      sortBy,
      sortDir,
    },
    needsNormalization,
  };
}

export function serializeCatalogQuery(query: CatalogQuery): Params {
  const params: Params = {};
  if (query.categoryId !== null) {
    params['categoryId'] = query.categoryId;
  }
  if (query.brand !== null && query.brand.trim().length > 0) {
    params['brand'] = query.brand.trim();
  }
  if (query.minPrice !== null) {
    params['minPrice'] = query.minPrice;
  }
  if (query.maxPrice !== null) {
    params['maxPrice'] = query.maxPrice;
  }
  if (query.page > 0) {
    params['page'] = query.page;
  }
  if (query.size !== DEFAULT_CATALOG_PAGE_SIZE) {
    params['size'] = query.size;
  }
  if (query.sortBy !== 'createdAt' || query.sortDir !== 'desc') {
    params['sortBy'] = query.sortBy;
    params['sortDir'] = query.sortDir;
  }
  return params;
}

export function hasActiveCatalogFilters(query: CatalogQuery): boolean {
  return (
    query.categoryId !== null ||
    query.brand !== null ||
    query.minPrice !== null ||
    query.maxPrice !== null
  );
}

export function countActiveCatalogFilters(query: CatalogQuery): number {
  let count = 0;
  if (query.categoryId !== null) count += 1;
  if (query.brand !== null) count += 1;
  if (query.minPrice !== null) count += 1;
  if (query.maxPrice !== null) count += 1;
  return count;
}

export function catalogQuerySignature(query: CatalogQuery): string {
  return JSON.stringify([
    query.categoryId,
    query.brand?.toLowerCase() ?? null,
    query.minPrice,
    query.maxPrice,
    query.page,
    query.size,
    query.sortBy,
    query.sortDir,
  ]);
}

export function parseSearchQuery(
  rawParams: Record<string, unknown>,
): ParsedQueryResult<CatalogSearchQuery> {
  let needsNormalization = Object.keys(rawParams).some(
    (key) => !ALLOWED_SEARCH_PARAM_KEYS.has(key),
  );

  const qParam = readScalarParam(rawParams, 'q');
  needsNormalization ||= qParam.invalidShape;
  const trimmedQ = (qParam.raw ?? '').trim().slice(0, MAX_KEYWORD_LENGTH);
  if (qParam.raw !== null && trimmedQ !== qParam.raw) {
    needsNormalization = true;
  }

  const pageParam = readScalarParam(rawParams, 'page');
  needsNormalization ||= pageParam.invalidShape;
  const parsedPage = parseNonNegativeInteger(pageParam.raw);
  if (pageParam.raw !== null && parsedPage === null) {
    needsNormalization = true;
  }
  const page = parsedPage ?? 0;

  const sizeParam = readScalarParam(rawParams, 'size');
  needsNormalization ||= sizeParam.invalidShape;
  const parsedSize = parsePositiveInteger(sizeParam.raw);
  const size = parsedSize !== null && PAGE_SIZE_SET.has(parsedSize) ? parsedSize : DEFAULT_CATALOG_PAGE_SIZE;
  if (sizeParam.raw !== null && (parsedSize === null || !PAGE_SIZE_SET.has(parsedSize))) {
    needsNormalization = true;
  }

  return {
    query: { q: trimmedQ, page, size },
    needsNormalization,
  };
}

export function serializeSearchQuery(query: CatalogSearchQuery): Params {
  const params: Params = {};
  const trimmed = query.q.trim();
  if (trimmed) {
    params['q'] = trimmed;
  }
  if (query.page > 0) {
    params['page'] = query.page;
  }
  if (query.size !== DEFAULT_CATALOG_PAGE_SIZE) {
    params['size'] = query.size;
  }
  return params;
}

export function searchQuerySignature(query: CatalogSearchQuery): string {
  return JSON.stringify([query.q, query.page, query.size]);
}

