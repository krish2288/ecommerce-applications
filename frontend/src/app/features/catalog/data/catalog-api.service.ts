import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { PageResponse } from '../../../core/api/page-response.model';
import { ProductDto } from './product.model';

export interface ProductListQuery {
  readonly page?: number;
  readonly size?: number;
  readonly sortBy?: 'id' | 'name' | 'price' | 'finalPrice' | 'rating' | 'createdAt' | 'updatedAt';
  readonly sortDir?: 'asc' | 'desc';
}

const EMPTY_PAGE: PageResponse<ProductDto> = {
  content: [],
  totalElements: 0,
  totalPages: 0,
  size: 10,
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
          size: query.size ?? 12,
          sortBy: query.sortBy ?? 'createdAt',
          sortDir: query.sortDir ?? 'desc',
        },
      })
      .pipe(
        map((res) => {
          const page = res.data;
          if (!page || !Array.isArray(page.content)) {
            return EMPTY_PAGE;
          }
          return {
            ...page,
            content: page.content,
          };
        }),
      );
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
}
