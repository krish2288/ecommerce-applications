import { inject, Injectable } from '@angular/core';
import { map, Observable, throwError } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { PageResponse } from '../../../core/api/page-response.model';
import {
  DEFAULT_CATALOG_PAGE_SIZE,
  CatalogSortField,
  SortDirection,
} from './catalog-query.model';
import { CategoryDto } from './category.model';
import { ProductDto } from './product.model';

export interface ProductListQuery {
  readonly page?: number;
  readonly size?: number;
  readonly sortBy?: CatalogSortField;
  readonly sortDir?: SortDirection;
}

export interface ProductFilterQuery extends ProductListQuery {
  readonly categoryId?: number | null;
  readonly brand?: string | null;
  readonly minPrice?: number | null;
  readonly maxPrice?: number | null;
}

const EMPTY_PAGE: PageResponse<ProductDto> = {
  content: [],
  totalElements: 0,
  totalPages: 0,
  size: DEFAULT_CATALOG_PAGE_SIZE,
  number: 0,
  first: true,
  last: true,
  empty: true,
};

/**
 * Reusable Gateway-bound catalog API facade (`GET /api/products/**`).
 */
@Injectable({ providedIn: 'root' })
export class CatalogApiService {
  private readonly api = inject(ApiClient);

  getProducts(query: ProductListQuery = {}): Observable<PageResponse<ProductDto>> {
    return this.api
      .get<PageResponse<ProductDto>>('/products', {
        params: {
          page: query.page ?? 0,
          size: query.size ?? DEFAULT_CATALOG_PAGE_SIZE,
          sortBy: query.sortBy ?? 'createdAt',
          sortDir: query.sortDir ?? 'desc',
        },
      })
      .pipe(map((res) => this.normalizePage(res.data)));
  }

  getFilteredProducts(query: ProductFilterQuery = {}): Observable<PageResponse<ProductDto>> {
    const params: Record<string, string | number> = {
      page: query.page ?? 0,
      size: query.size ?? DEFAULT_CATALOG_PAGE_SIZE,
      sortBy: query.sortBy ?? 'createdAt',
      sortDir: query.sortDir ?? 'desc',
    };

    if (query.categoryId !== null && query.categoryId !== undefined) {
      params['categoryId'] = query.categoryId;
    }
    const brand = query.brand?.trim();
    if (brand) {
      params['brand'] = brand;
    }
    if (query.minPrice !== null && query.minPrice !== undefined) {
      params['minPrice'] = query.minPrice;
    }
    if (query.maxPrice !== null && query.maxPrice !== undefined) {
      params['maxPrice'] = query.maxPrice;
    }

    return this.api
      .get<PageResponse<ProductDto>>('/products/filter', { params })
      .pipe(map((res) => this.normalizePage(res.data)));
  }

  searchProducts(
    keyword: string,
    page = 0,
    size = DEFAULT_CATALOG_PAGE_SIZE,
  ): Observable<PageResponse<ProductDto>> {
    const trimmed = keyword.trim();
    if (!trimmed) {
      return throwError(() => new Error('Search keyword must not be blank.'));
    }

    return this.api
      .get<PageResponse<ProductDto>>('/products/search', {
        params: {
          keyword: trimmed,
          page,
          size,
        },
      })
      .pipe(map((res) => this.normalizePage(res.data)));
  }

  getProductsByCategory(
    categoryId: number,
    page = 0,
    size = DEFAULT_CATALOG_PAGE_SIZE,
  ): Observable<PageResponse<ProductDto>> {
    return this.api
      .get<PageResponse<ProductDto>>(`/products/category/${categoryId}`, {
        params: { page, size },
      })
      .pipe(map((res) => this.normalizePage(res.data)));
  }

  getTopRatedProducts(limit = 8): Observable<readonly ProductDto[]> {
    return this.api
      .get<readonly ProductDto[]>('/products/top-rated', {
        params: { limit },
      })
      .pipe(map((res) => (Array.isArray(res.data) ? res.data : [])));
  }

  getProductById(id: number): Observable<ProductDto> {
    return this.api.get<ProductDto>(`/products/${id}`).pipe(
      map((res) => {
        if (!res.data) {
          throw new Error('Catalog response did not contain product data.');
        }
        return res.data;
      }),
    );
  }

  /** Raw uncoerced page summary (`GET /api/products`) so callers can distinguish malformed envelopes from verified zero. */
  getProductSummaryPage(size = 1): Observable<PageResponse<ProductDto> | null> {
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 1;
    return this.api
      .get<PageResponse<ProductDto>>('/products', {
        params: { page: 0, size: safeSize, sortBy: 'createdAt', sortDir: 'desc' },
      })
      .pipe(map((res) => res.data ?? null));
  }

  /** Raw uncoerced category list (`GET /api/categories`). */
  getCategories(): Observable<readonly CategoryDto[] | null> {
    return this.api.get<readonly CategoryDto[]>('/categories').pipe(map((res) => res.data ?? null));
  }

  private normalizePage(page: PageResponse<ProductDto> | null | undefined): PageResponse<ProductDto> {
    if (!page || !Array.isArray(page.content)) {
      return EMPTY_PAGE;
    }
    return {
      ...page,
      content: page.content,
    };
  }
}
