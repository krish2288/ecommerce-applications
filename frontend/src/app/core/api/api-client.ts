import {
  HttpClient,
  HttpContext,
  HttpHeaders,
  HttpParams,
  HttpResponse,
} from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { defer, map, Observable } from 'rxjs';
import { API_GATEWAY_CONFIG, resolveGatewayUrl } from '../config/api.config';
import { mapUnsuccessfulEnvelope } from '../errors/api-error.mapper';
import { ApiResponse } from './api-response.model';

export type ApiQueryParamValue =
  | string
  | number
  | boolean
  | readonly (string | number | boolean)[]
  | null
  | undefined;

export interface ApiRequestOptions {
  readonly params?: HttpParams | Readonly<Record<string, ApiQueryParamValue>>;
  readonly headers?: HttpHeaders | Readonly<Record<string, string>>;
  readonly idempotencyKey?: string;
  readonly context?: HttpContext;
}

export interface ApiHttpResponse<T> {
  readonly status: number;
  readonly headers: HttpHeaders;
  readonly body: ApiResponse<T>;
  readonly requestId: string | null;
}

/**
 * Lightweight Gateway-bound `HttpClient` service preserving HTTP status & headers
 * (e.g., `202 Accepted` payment recovery metadata and `X-Request-Id`), normalizing
 * `ApiResponse<T>`, supporting `Idempotency-Key`, and never auto-retrying mutations.
 */
@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly http = inject(HttpClient);
  private readonly apiConfig = inject(API_GATEWAY_CONFIG);

  get<T>(endpoint: string, options?: ApiRequestOptions): Observable<ApiResponse<T>> {
    return this.getResponse<T>(endpoint, options).pipe(map((res) => res.body));
  }

  post<T>(endpoint: string, body: unknown, options?: ApiRequestOptions): Observable<ApiResponse<T>> {
    return this.postResponse<T>(endpoint, body, options).pipe(map((res) => res.body));
  }

  put<T>(endpoint: string, body: unknown, options?: ApiRequestOptions): Observable<ApiResponse<T>> {
    return this.putResponse<T>(endpoint, body, options).pipe(map((res) => res.body));
  }

  patch<T>(
    endpoint: string,
    body: unknown,
    options?: ApiRequestOptions,
  ): Observable<ApiResponse<T>> {
    return this.patchResponse<T>(endpoint, body, options).pipe(map((res) => res.body));
  }

  delete<T>(endpoint: string, options?: ApiRequestOptions): Observable<ApiResponse<T>> {
    return this.deleteResponse<T>(endpoint, options).pipe(map((res) => res.body));
  }

  getResponse<T>(endpoint: string, options?: ApiRequestOptions): Observable<ApiHttpResponse<T>> {
    return this.send<T>('GET', endpoint, null, options);
  }

  postResponse<T>(
    endpoint: string,
    body: unknown,
    options?: ApiRequestOptions,
  ): Observable<ApiHttpResponse<T>> {
    return this.send<T>('POST', endpoint, body, options);
  }

  putResponse<T>(
    endpoint: string,
    body: unknown,
    options?: ApiRequestOptions,
  ): Observable<ApiHttpResponse<T>> {
    return this.send<T>('PUT', endpoint, body, options);
  }

  patchResponse<T>(
    endpoint: string,
    body: unknown,
    options?: ApiRequestOptions,
  ): Observable<ApiHttpResponse<T>> {
    return this.send<T>('PATCH', endpoint, body, options);
  }

  deleteResponse<T>(endpoint: string, options?: ApiRequestOptions): Observable<ApiHttpResponse<T>> {
    return this.send<T>('DELETE', endpoint, null, options);
  }

  private send<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    endpoint: string,
    body: unknown,
    options?: ApiRequestOptions,
  ): Observable<ApiHttpResponse<T>> {
    return defer(() => {
      const url = resolveGatewayUrl(endpoint, this.apiConfig);
      const params = this.buildParams(options?.params);
      const headers = this.buildHeaders(options?.headers, options?.idempotencyKey);

      return this.http
        .request<ApiResponse<T>>(method, url, {
          body: method === 'GET' || method === 'DELETE' ? undefined : body,
          params,
          headers,
          context: options?.context,
          observe: 'response',
        })
        .pipe(map((res) => this.normalizeHttpResponse(res)));
    });
  }

  private normalizeHttpResponse<T>(response: HttpResponse<ApiResponse<T>>): ApiHttpResponse<T> {
    const requestId =
      response.headers.get('X-Request-Id') ?? response.body?.requestId ?? null;

    if (response.status === 204 || response.body === null) {
      const emptyEnvelope: ApiResponse<T> = {
        success: response.status >= 200 && response.status < 300,
        message: response.status === 204 ? 'No content' : '',
        data: null,
        ...(requestId ? { requestId } : {}),
      };
      return {
        status: response.status,
        headers: response.headers,
        body: emptyEnvelope,
        requestId,
      };
    }

    const envelope: ApiResponse<T> = {
      ...response.body,
      data: response.body.data ?? null,
    };

    if (envelope.success === false) {
      throw mapUnsuccessfulEnvelope(envelope, response.status, requestId);
    }

    return {
      status: response.status,
      headers: response.headers,
      body: envelope,
      requestId,
    };
  }

  private buildParams(
    params?: HttpParams | Readonly<Record<string, ApiQueryParamValue>>,
  ): HttpParams | undefined {
    if (!params) {
      return undefined;
    }
    if (params instanceof HttpParams) {
      return params;
    }
    let httpParams = new HttpParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === null || value === undefined) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          httpParams = httpParams.append(key, String(item));
        }
      } else {
        httpParams = httpParams.set(key, String(value));
      }
    }
    return httpParams;
  }

  private buildHeaders(
    headers?: HttpHeaders | Readonly<Record<string, string>>,
    idempotencyKey?: string,
  ): HttpHeaders | undefined {
    let result = headers instanceof HttpHeaders ? headers : new HttpHeaders(headers ?? undefined);
    const trimmedKey = idempotencyKey?.trim();
    if (trimmedKey) {
      result = result.set('Idempotency-Key', trimmedKey);
    }
    return result.keys().length > 0 ? result : undefined;
  }
}
