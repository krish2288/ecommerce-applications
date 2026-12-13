export const DEFAULT_CATALOG_PAGE_SIZE = 12;
export const CATALOG_PAGE_SIZE_OPTIONS = [12, 24, 48] as const;

export const CATALOG_SORT_FIELDS = [
  'id',
  'name',
  'price',
  'finalPrice',
  'rating',
  'createdAt',
  'updatedAt',
] as const;

export type CatalogSortField = (typeof CATALOG_SORT_FIELDS)[number];
export type SortDirection = 'asc' | 'desc';

export interface CatalogQuery {
  readonly categoryId: number | null;
  readonly brand: string | null;
  readonly minPrice: number | null;
  readonly maxPrice: number | null;
  readonly page: number;
  readonly size: number;
  readonly sortBy: CatalogSortField;
  readonly sortDir: SortDirection;
}

export interface CatalogSearchQuery {
  readonly q: string;
  readonly page: number;
  readonly size: number;
}

export interface CatalogSortOption {
  readonly key: string;
  readonly label: string;
  readonly sortBy: CatalogSortField;
  readonly sortDir: SortDirection;
}

export const CATALOG_SORT_OPTIONS: readonly CatalogSortOption[] = [
  { key: 'createdAt:desc', label: 'Latest arrivals', sortBy: 'createdAt', sortDir: 'desc' },
  { key: 'finalPrice:asc', label: 'Price: Low to High', sortBy: 'finalPrice', sortDir: 'asc' },
  { key: 'finalPrice:desc', label: 'Price: High to Low', sortBy: 'finalPrice', sortDir: 'desc' },
  { key: 'rating:desc', label: 'Top rated', sortBy: 'rating', sortDir: 'desc' },
  { key: 'name:asc', label: 'Name: A to Z', sortBy: 'name', sortDir: 'asc' },
  { key: 'name:desc', label: 'Name: Z to A', sortBy: 'name', sortDir: 'desc' },
] as const;

export interface ParsedQueryResult<T> {
  readonly query: T;
  readonly needsNormalization: boolean;
}

