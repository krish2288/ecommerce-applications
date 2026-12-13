import { inject, Injectable } from '@angular/core';
import { catchError, map, Observable, of, throwError } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { PageResponse } from '../../../core/api/page-response.model';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  PaymentDto,
  PaymentLookupOutcome,
  PaymentRefundDto,
} from './payment.model';

function requireData<T>(res: ApiResponse<T>): T {
  if (res.data === null || res.data === undefined) {
    throw new Error('Payment service returned an empty data payload.');
  }
  return res.data;
}

/**
 * Read-only Payment Service API client routed exclusively through API Gateway (`/api/payments/**`).
 * Phase 9.9.1 excludes payment creation, event-retry, and refund mutations cleanly.
 */
@Injectable({ providedIn: 'root' })
export class PaymentApiService {
  private readonly api = inject(ApiClient);

  lookupPaymentByOrderId(orderId: number): Observable<PaymentLookupOutcome> {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }

    return this.api.get<PaymentDto>(`/payments/order/${orderId}`).pipe(
      map((res): PaymentLookupOutcome => {
        if (!res.data) {
          return {
            kind: 'unavailable',
            message: 'Payment service returned an empty payment response.',
            status: 200,
          };
        }
        return { kind: 'found', payment: res.data };
      }),
      catchError((err: unknown): Observable<PaymentLookupOutcome> => {
        if (err instanceof ApiError) {
          if (err.status === 404) {
            return of({ kind: 'not-found' });
          }
          if (err.status === 403) {
            return of({ kind: 'forbidden', message: err.message });
          }
          return of({
            kind: 'unavailable',
            message: err.message,
            status: err.status || null,
          });
        }
        return of({
          kind: 'unavailable',
          message: 'Unable to reach Payment Service right now. Retry checking payment status.',
          status: null,
        });
      }),
    );
  }

  getPaymentById(paymentId: number): Observable<PaymentDto> {
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
      return throwError(() => new Error('Invalid payment identifier.'));
    }
    return this.api.get<PaymentDto>(`/payments/${paymentId}`).pipe(map(requireData));
  }

  getMyPayments(page = 0, size = 10): Observable<PageResponse<PaymentDto>> {
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 10;
    return this.api
      .get<PageResponse<PaymentDto>>('/payments/my', {
        params: { page: safePage, size: safeSize },
      })
      .pipe(map(requireData));
  }

  getPaymentRefunds(paymentId: number): Observable<readonly PaymentRefundDto[]> {
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
      return throwError(() => new Error('Invalid payment identifier.'));
    }
    return this.api
      .get<readonly PaymentRefundDto[]>(`/payments/${paymentId}/refunds`)
      .pipe(map(requireData));
  }
}
