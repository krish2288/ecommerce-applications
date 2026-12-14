import { inject, Injectable } from '@angular/core';
import { map, Observable, throwError } from 'rxjs';
import { ApiClient, ApiHttpResponse } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { PageResponse } from '../../../core/api/page-response.model';
import {
  CreateOrderRequestDto,
  KnownOrderStatus,
  ORDER_STATUS_VALUES,
  OrderDashboardStatsDto,
  OrderDto,
  OrderItemDto,
  UpdateOrderStatusRequestDto,
} from './order.model';

function requireData<T>(res: ApiResponse<T>): T {
  if (res.data === null || res.data === undefined) {
    throw new Error('Order service returned an empty data payload.');
  }
  return res.data;
}

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const MAX_ADDRESS_LENGTH = 500;
const MAX_ITEM_QUANTITY = 1000;

@Injectable({ providedIn: 'root' })
export class OrderApiService {
  private readonly api = inject(ApiClient);

  /**
   * Submits an authoritative order creation or idempotent replay via Gateway.
   * Never sends customer IDs, unit prices, tax, shipping, or totals; passes the
   * idempotency key solely via the `Idempotency-Key` request header.
   */
  createOrder(
    request: CreateOrderRequestDto,
    idempotencyKey: string,
  ): Observable<ApiHttpResponse<OrderDto>> {
    const trimmedKey = idempotencyKey.trim();
    if (!trimmedKey || trimmedKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return throwError(
        () => new Error('A valid non-empty Idempotency-Key (<= 128 chars) is required.'),
      );
    }

    const trimmedAddress = request.shippingAddress.trim();
    if (!trimmedAddress || trimmedAddress.length > MAX_ADDRESS_LENGTH) {
      return throwError(
        () => new Error('Shipping address must be non-empty and <= 500 characters.'),
      );
    }

    const sanitizedPayload: CreateOrderRequestDto =
      request.items && request.items.length > 0
        ? {
            shippingAddress: trimmedAddress,
            items: request.items.map((line) => ({
              productId: Math.trunc(line.productId),
              quantity: Math.min(MAX_ITEM_QUANTITY, Math.max(1, Math.trunc(line.quantity))),
            })),
          }
        : { shippingAddress: trimmedAddress };

    return this.api.postResponse<OrderDto>('/orders', sanitizedPayload, {
      idempotencyKey: trimmedKey,
    });
  }

  getOrderById(orderId: number): Observable<OrderDto> {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }
    return this.api.get<OrderDto>(`/orders/${orderId}`).pipe(map(requireData));
  }

  getOrderByNumber(orderNumber: string): Observable<OrderDto> {
    const clean = orderNumber.trim();
    if (!clean || clean.length > 50 || !/^[A-Za-z0-9-]+$/.test(clean)) {
      return throwError(() => new Error('Invalid order number.'));
    }
    return this.api
      .get<OrderDto>(`/orders/number/${encodeURIComponent(clean)}`)
      .pipe(map(requireData));
  }

  getMyOrders(page = 0, size = 10): Observable<PageResponse<OrderDto>> {
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 10;
    return this.api
      .get<PageResponse<OrderDto>>('/orders/my', {
        params: { page: safePage, size: safeSize },
      })
      .pipe(map(requireData));
  }

  getOrderItems(orderId: number): Observable<readonly OrderItemDto[]> {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }
    return this.api
      .get<readonly OrderItemDto[]>(`/orders/${orderId}/items`)
      .pipe(map(requireData));
  }

  cancelOrder(orderId: number): Observable<OrderDto> {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }
    return this.api.put<OrderDto>(`/orders/${orderId}/cancel`, {}).pipe(map(requireData));
  }

  /** Raw admin order stats (`GET /api/orders/stats`, ADMIN role). */
  getDashboardStats(): Observable<OrderDashboardStatsDto | null> {
    return this.api
      .get<OrderDashboardStatsDto>('/orders/stats')
      .pipe(map((res) => res.data ?? null));
  }

  /** Authoritative admin order listing sorted newest first (`GET /api/orders`, ADMIN role). */
  getAllOrders(page = 0, size = 20): Observable<PageResponse<OrderDto>> {
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 20;
    return this.api
      .get<PageResponse<OrderDto>>('/orders', {
        params: { page: safePage, size: safeSize },
      })
      .pipe(map(requireData));
  }

  /** Customer orders lookup (`GET /api/orders/customer/{customerId}`, ADMIN or owner). */
  getOrdersByCustomerId(
    customerId: number,
    page = 0,
    size = 20,
  ): Observable<PageResponse<OrderDto>> {
    if (!Number.isSafeInteger(customerId) || customerId < 1) {
      return throwError(() => new Error('Invalid customer identifier.'));
    }
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 20;
    return this.api
      .get<PageResponse<OrderDto>>(`/orders/customer/${customerId}`, {
        params: { page: safePage, size: safeSize },
      })
      .pipe(map(requireData));
  }

  /** Admin order lifecycle transition (`PUT /api/orders/{id}/status`, ADMIN role, zero auto retries). */
  updateOrderStatus(
    orderId: number,
    orderStatus: KnownOrderStatus,
  ): Observable<OrderDto> {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }
    if (!(ORDER_STATUS_VALUES as readonly string[]).includes(orderStatus)) {
      return throwError(() => new Error('Unsupported target order status.'));
    }
    const body: UpdateOrderStatusRequestDto = { orderStatus };
    return this.api.put<OrderDto>(`/orders/${orderId}/status`, body).pipe(map(requireData));
  }
}
