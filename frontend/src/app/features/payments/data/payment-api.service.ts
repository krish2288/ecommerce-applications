import { inject, Injectable } from '@angular/core';
import { catchError, map, Observable, of, throwError } from 'rxjs';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { PageResponse } from '../../../core/api/page-response.model';
import { ApiError } from '../../../core/errors/api-error.model';
import {
  isKnownPaymentRecordStatus,
  isSupportedPaymentMethod,
  PaymentDto,
  PaymentLookupOutcome,
  PaymentProcessOutcome,
  PaymentRefundDto,
  PaymentStatsDto,
  ProcessPaymentRequestDto,
} from './payment.model';

function requireData<T>(res: ApiResponse<T>): T {
  if (res.data === null || res.data === undefined) {
    throw new Error('Payment service returned an empty data payload.');
  }
  return res.data;
}

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

function isValidPaymentLookupPayload(payment: unknown, expectedOrderId: number): payment is PaymentDto {
  if (!payment || typeof payment !== 'object') {
    return false;
  }
  const p = payment as Partial<PaymentDto>;
  return (
    typeof p.id === 'number' &&
    Number.isSafeInteger(p.id) &&
    p.id >= 1 &&
    typeof p.orderId === 'number' &&
    Number.isSafeInteger(p.orderId) &&
    p.orderId === expectedOrderId &&
    typeof p.customerId === 'number' &&
    Number.isSafeInteger(p.customerId) &&
    p.customerId >= 1 &&
    typeof p.paymentReference === 'string' &&
    p.paymentReference.trim().length > 0 &&
    typeof p.status === 'string' &&
    p.status.trim().length > 0 &&
    typeof p.amount === 'number' &&
    Number.isFinite(p.amount)
  );
}

/**
 * Payment Service API client routed exclusively through API Gateway (`/api/payments/**`).
 * Preserves exact HTTP status (`200`/`201`/`202`/`409`/`503`) and structured error codes
 * with zero automatic POST retries.
 */
@Injectable({ providedIn: 'root' })
export class PaymentApiService {
  private readonly api = inject(ApiClient);

  processPayment(
    request: ProcessPaymentRequestDto,
    idempotencyKey: string,
  ): Observable<PaymentProcessOutcome> {
    if (!Number.isSafeInteger(request.orderId) || request.orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }
    if (typeof request.amount !== 'number' || !Number.isFinite(request.amount) || request.amount <= 0) {
      return throwError(() => new Error('Payment amount must be greater than zero.'));
    }
    if (!isSupportedPaymentMethod(request.paymentMethod)) {
      return throwError(() => new Error('Unsupported payment method requested.'));
    }
    if (request.currency !== 'USD') {
      return throwError(() => new Error('Only USD currency is supported.'));
    }
    const cleanKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
    if (!cleanKey || cleanKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return throwError(() => new Error('Valid payment idempotency key is required.'));
    }

    const sanitizedPayload: ProcessPaymentRequestDto = {
      orderId: request.orderId,
      amount: request.amount,
      currency: 'USD',
      paymentMethod: request.paymentMethod,
    };

    return this.api
      .postResponse<PaymentDto>('/payments', sanitizedPayload, {
        idempotencyKey: cleanKey,
      })
      .pipe(
        map((res): PaymentProcessOutcome => {
          const payment = res.body?.data;
          if (!payment) {
            return {
              kind: 'unavailable',
              httpStatus: res.status || 200,
              errorCode: res.body?.errorCode ?? null,
              message: 'Payment service returned an empty response payload. Verify status before retrying.',
              outcomeUnconfirmed: true,
            };
          }
          if (res.status === 202) {
            return {
              kind: 'sync-pending',
              httpStatus: 202,
              message:
                res.body?.message ??
                'Payment succeeded; order and inventory synchronization is in progress.',
              payment,
            };
          }
          return {
            kind: 'settled',
            httpStatus: res.status === 200 ? 200 : 201,
            idempotentReplay: res.status === 200,
            message: res.body?.message ?? 'Payment processed',
            payment,
          };
        }),
        catchError((err: unknown): Observable<PaymentProcessOutcome> => {
          if (err instanceof ApiError) {
            if (err.status === 409) {
              return of({
                kind: 'conflict',
                httpStatus: 409,
                errorCode: err.errorCode,
                message: err.message,
              });
            }
            if (err.status === 401 || err.status === 403) {
              return of({
                kind: 'auth-error',
                httpStatus: err.status,
                errorCode: err.errorCode,
                message: err.message,
              });
            }
            if (err.status === 400 || err.status === 404) {
              return of({
                kind: 'rejected',
                httpStatus: err.status,
                errorCode: err.errorCode,
                message: err.message,
              });
            }
            return of({
              kind: 'unavailable',
              httpStatus: err.status || null,
              errorCode: err.errorCode,
              message: err.message,
              outcomeUnconfirmed: true,
            });
          }
          return of({
            kind: 'unavailable',
            httpStatus: null,
            errorCode: null,
            message: 'Unable to confirm payment outcome due to a network interruption.',
            outcomeUnconfirmed: true,
          });
        }),
      );
  }

  lookupPaymentByOrderId(orderId: number): Observable<PaymentLookupOutcome> {
    if (!Number.isSafeInteger(orderId) || orderId < 1) {
      return throwError(() => new Error('Invalid order identifier.'));
    }

    return this.api.get<PaymentDto>(`/payments/order/${orderId}`).pipe(
      map((res): PaymentLookupOutcome => {
        if (!res.data || !isValidPaymentLookupPayload(res.data, orderId)) {
          return {
            kind: 'unavailable',
            message: 'Payment service returned an empty or malformed payment response.',
            status: 200,
          };
        }
        return { kind: 'found', payment: res.data };
      }),
      catchError((err: unknown): Observable<PaymentLookupOutcome> => {
        if (err instanceof ApiError) {
          if (
            err.status === 404 &&
            (err.errorCode ?? '').trim().toUpperCase() === 'PAYMENT_NOT_FOUND'
          ) {
            return of({ kind: 'not-found' });
          }
          if (err.status === 404) {
            return of({
              kind: 'unavailable',
              message:
                err.message ||
                'Payment lookup returned an unexpected 404 response without PAYMENT_NOT_FOUND.',
              status: 404,
            });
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

  /** Global administrator payment collection (`GET /api/payments`, ADMIN role). */
  getAllPayments(
    page = 0,
    size = 20,
    status?: string | null,
  ): Observable<PageResponse<PaymentDto>> {
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 20;
    const trimmedStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
    if (trimmedStatus.length > 0 && !isKnownPaymentRecordStatus(trimmedStatus)) {
      return throwError(() => new Error('Unsupported payment status filter requested.'));
    }

    const params: Record<string, string | number> =
      trimmedStatus.length > 0
        ? { page: safePage, size: safeSize, status: trimmedStatus }
        : { page: safePage, size: safeSize };

    return this.api
      .get<PageResponse<PaymentDto>>('/payments', { params })
      .pipe(map(requireData));
  }

  /** Customer-scoped or administrator payment lookup by customer (`GET /api/payments/customer/{customerId}`). */
  getPaymentsByCustomerId(
    customerId: number,
    page = 0,
    size = 20,
  ): Observable<PageResponse<PaymentDto>> {
    if (!Number.isSafeInteger(customerId) || customerId < 1) {
      return throwError(() => new Error('Invalid customer identifier.'));
    }
    const safePage = Number.isSafeInteger(page) && page >= 0 ? page : 0;
    const safeSize = Number.isSafeInteger(size) && size >= 1 && size <= 100 ? size : 20;
    return this.api
      .get<PageResponse<PaymentDto>>(`/payments/customer/${customerId}`, {
        params: { page: safePage, size: safeSize },
      })
      .pipe(map(requireData));
  }

  /** Raw payment stats (`GET /api/payments/stats`, ADMIN role). */
  getPaymentStats(): Observable<PaymentStatsDto | null> {
    return this.api
      .get<PaymentStatsDto>('/payments/stats')
      .pipe(map((res) => res.data ?? null));
  }
}
