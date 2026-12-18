import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiError } from '../../../core/errors/api-error.model';
import { PaymentApiService } from './payment-api.service';
import { PaymentDto } from './payment.model';

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-12345678',
    orderId: 91,
    customerId: 10,
    amount: 118,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 118,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-GW-1',
    simulated: true,
    provider: 'SIMULATED_GATEWAY',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: '2026-12-13T12:05:00Z',
    failureReason: null,
    createdAt: '2026-12-13T12:04:00Z',
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

describe('PaymentApiService', () => {
  function setup(
    getImpl: ReturnType<typeof vi.fn>,
    postResponseImpl: ReturnType<typeof vi.fn> = vi.fn(),
  ) {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentApiService,
        {
          provide: ApiClient,
          useValue: { get: getImpl, postResponse: postResponseImpl },
        },
      ],
    });
    return {
      service: TestBed.inject(PaymentApiService),
      getImpl,
      postResponseImpl,
    };
  }

  it('parses found payment and distinguishes 404 not-found vs 403 forbidden vs 503 unavailable', async () => {
    const getMock = vi
      .fn()
      .mockReturnValueOnce(of({ success: true, message: 'OK', data: makePayment(), timestamp: '' }))
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'NOT_FOUND',
              status: 404,
              errorCode: 'PAYMENT_NOT_FOUND',
              message: 'Not found',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments/order/92',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'FORBIDDEN',
              status: 403,
              errorCode: 'FORBIDDEN',
              message: 'Forbidden',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments/order/93',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'GATEWAY',
              status: 503,
              errorCode: 'SERVICE_UNAVAILABLE',
              message: 'Payment service unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments/order/94',
              isNetworkError: false,
            }),
        ),
      );

    const { service } = setup(getMock);

    const found = await firstValueFrom(service.lookupPaymentByOrderId(91));
    expect(found.kind).toBe('found');
    if (found.kind === 'found') {
      expect(found.payment.paymentReference).toBe('PAY-12345678');
    }

    const notFound = await firstValueFrom(service.lookupPaymentByOrderId(92));
    expect(notFound.kind).toBe('not-found');

    const forbidden = await firstValueFrom(service.lookupPaymentByOrderId(93));
    expect(forbidden.kind).toBe('forbidden');

    const unavailable = await firstValueFrom(service.lookupPaymentByOrderId(94));
    expect(unavailable.kind).toBe('unavailable');
    if (unavailable.kind === 'unavailable') {
      expect(unavailable.status).toBe(503);
    }

    // Generic 404 without PAYMENT_NOT_FOUND and malformed 200 payload must NOT be treated as 'not-found'
    getMock
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'NOT_FOUND',
              status: 404,
              errorCode: null,
              message: 'Gateway route not found',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments/order/95',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        of({ success: true, message: 'OK', data: { id: 0, orderId: 96 }, timestamp: '' }),
      );

    const route404 = await firstValueFrom(service.lookupPaymentByOrderId(95));
    expect(route404.kind).toBe('unavailable');
    const malformed200 = await firstValueFrom(service.lookupPaymentByOrderId(96));
    expect(malformed200.kind).toBe('unavailable');

    expect(getMock).toHaveBeenNthCalledWith(1, '/payments/order/91');
  });

  it('rejects invalid identifiers cleanly and supports read-only payment/refund queries', async () => {
    const getMock = vi
      .fn()
      .mockReturnValueOnce(of({ success: true, message: 'OK', data: makePayment(), timestamp: '' }))
      .mockReturnValueOnce(
        of({
          success: true,
          message: 'OK',
          data: { content: [makePayment()], number: 0, size: 10, totalElements: 1, totalPages: 1, first: true, last: true, empty: false },
          timestamp: '',
        }),
      )
      .mockReturnValueOnce(of({ success: true, message: 'OK', data: [], timestamp: '' }));

    const { service } = setup(getMock);

    await expect(firstValueFrom(service.lookupPaymentByOrderId(0))).rejects.toThrow();
    await expect(firstValueFrom(service.lookupPaymentByOrderId(-5))).rejects.toThrow();
    await expect(firstValueFrom(service.lookupPaymentByOrderId(1.5))).rejects.toThrow();
    await expect(firstValueFrom(service.getPaymentById(Number.MAX_SAFE_INTEGER + 1))).rejects.toThrow();
    expect(getMock).not.toHaveBeenCalled();

    const byId = await firstValueFrom(service.getPaymentById(50));
    expect(byId.id).toBe(50);

    const my = await firstValueFrom(service.getMyPayments(0, 10));
    expect(my.totalElements).toBe(1);

    const refunds = await firstValueFrom(service.getPaymentRefunds(50));
    expect(refunds).toEqual([]);
  });

  it('dispatches verified POST /api/payments contract with Idempotency-Key and preserves 201, 200, 202, 409, and 503', async () => {
    const postMock = vi
      .fn()
      .mockReturnValueOnce(
        of({
          status: 201,
          body: { success: true, message: 'Payment processed', data: makePayment(), timestamp: '' },
        }),
      )
      .mockReturnValueOnce(
        of({
          status: 200,
          body: { success: true, message: 'Existing payment returned idempotently', data: makePayment(), timestamp: '' },
        }),
      )
      .mockReturnValueOnce(
        of({
          status: 202,
          body: {
            success: true,
            message: 'Sync pending',
            data: makePayment({ eventDispatchStatus: 'FAILED' }),
            timestamp: '',
          },
        }),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'CONFLICT',
              status: 409,
              errorCode: 'PAYMENT_IN_PROGRESS',
              message: 'Payment attempt already active',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'SERVER',
              status: 503,
              errorCode: 'SERVICE_UNAVAILABLE',
              message: 'Service temporarily unavailable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments',
              isNetworkError: true,
            }),
        ),
      );

    const { service } = setup(vi.fn(), postMock);

    const req = { orderId: 91, amount: 118, currency: 'INR' as const, paymentMethod: 'CARD' as const };
    const r201 = await firstValueFrom(service.processPayment(req, 'key-11111111'));
    expect(r201.kind).toBe('settled');
    if (r201.kind === 'settled') {
      expect(r201.httpStatus).toBe(201);
      expect(r201.idempotentReplay).toBe(false);
    }
    expect(postMock).toHaveBeenNthCalledWith(1, '/payments', req, { idempotencyKey: 'key-11111111' });

    const r200 = await firstValueFrom(service.processPayment(req, 'key-11111111'));
    expect(r200.kind).toBe('settled');
    if (r200.kind === 'settled') {
      expect(r200.idempotentReplay).toBe(true);
    }

    const r202 = await firstValueFrom(service.processPayment(req, 'key-22222222'));
    expect(r202.kind).toBe('sync-pending');

    const r409 = await firstValueFrom(service.processPayment(req, 'key-33333333'));
    expect(r409.kind).toBe('conflict');
    if (r409.kind === 'conflict') {
      expect(r409.errorCode).toBe('PAYMENT_IN_PROGRESS');
    }

    const r503 = await firstValueFrom(service.processPayment(req, 'key-44444444'));
    expect(r503.kind).toBe('unavailable');
    if (r503.kind === 'unavailable') {
      expect(r503.outcomeUnconfirmed).toBe(true);
    }

    // Invalid payloads fail fast before network call
    await expect(
      firstValueFrom(service.processPayment({ orderId: 0, amount: 10, currency: 'INR', paymentMethod: 'CARD' }, 'k-12345678')),
    ).rejects.toThrow();
    expect(postMock).toHaveBeenCalledTimes(5);
  });

  it('dispatches validated admin payment collection and customer lookup contracts', async () => {
    const pageData = {
      content: [makePayment()],
      number: 0,
      size: 20,
      totalElements: 1,
      totalPages: 1,
      first: true,
      last: true,
      empty: false,
    };
    const getMock = vi
      .fn()
      .mockReturnValue(of({ success: true, message: 'OK', data: pageData, timestamp: '' }));

    const { service } = setup(getMock);

    await firstValueFrom(service.getAllPayments(0, 20));
    expect(getMock).toHaveBeenNthCalledWith(1, '/payments', { params: { page: 0, size: 20 } });

    await firstValueFrom(service.getAllPayments(1, 50, 'unknown'));
    expect(getMock).toHaveBeenNthCalledWith(2, '/payments', {
      params: { page: 1, size: 50, status: 'UNKNOWN' },
    });

    await expect(firstValueFrom(service.getAllPayments(0, 20, 'INVALID_STATUS'))).rejects.toThrow();

    await firstValueFrom(service.getPaymentsByCustomerId(10, 0, 20));
    expect(getMock).toHaveBeenNthCalledWith(3, '/payments/customer/10', {
      params: { page: 0, size: 20 },
    });

    await expect(firstValueFrom(service.getPaymentsByCustomerId(0))).rejects.toThrow();
    expect(getMock).toHaveBeenCalledTimes(3);
  });

  it('refundPayment preserves 200/201/403/409/503/malformed outcomes with zero retries and strict idempotency validation', async () => {
    const validRefund = {
      id: 700,
      refundReference: 'RFND-700',
      paymentId: 50,
      orderId: 91,
      amount: 40,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Damaged item',
      gatewayRefundId: 'SIM-RFND-700',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T11:00:00Z',
    };
    const postMock = vi
      .fn()
      .mockReturnValueOnce(
        of({ status: 201, body: { success: true, message: 'Refund processed', data: validRefund, timestamp: '' } }),
      )
      .mockReturnValueOnce(
        of({ status: 200, body: { success: true, message: 'Replay', data: validRefund, timestamp: '' } }),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'CONFLICT',
              status: 409,
              errorCode: 'REFUND_AMOUNT_EXCEEDS_BALANCE',
              message: 'Exceeds balance',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments/50/refund',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'SERVER',
              status: 503,
              errorCode: 'SERVICE_UNAVAILABLE',
              message: 'Down',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/api/payments/50/refund',
              isNetworkError: false,
            }),
        ),
      )
      .mockReturnValueOnce(
        of({
          status: 201,
          body: {
            success: true,
            message: 'Malformed',
            data: { ...validRefund, orderId: 999 },
            timestamp: '',
          },
        }),
      );

    const { service } = setup(vi.fn(), postMock);

    const r201 = await firstValueFrom(
      service.refundPayment(50, { amount: 40, reason: 'Damaged item' }, 'rf-key-1', 91),
    );
    expect(r201.kind).toBe('completed');
    expect(postMock).toHaveBeenNthCalledWith(
      1,
      '/payments/50/refund',
      { reason: 'Damaged item', idempotencyKey: 'rf-key-1', amount: 40 },
      { idempotencyKey: 'rf-key-1' },
    );

    const r200 = await firstValueFrom(
      service.refundPayment(50, { amount: null, reason: 'Remaining' }, 'rf-key-1', 91),
    );
    expect(r200.kind).toBe('replayed');
    expect(postMock).toHaveBeenNthCalledWith(
      2,
      '/payments/50/refund',
      { reason: 'Remaining', idempotencyKey: 'rf-key-1' },
      { idempotencyKey: 'rf-key-1' },
    );

    const r409 = await firstValueFrom(
      service.refundPayment(50, { amount: 900, reason: 'Excess' }, 'rf-key-2', 91),
    );
    expect(r409.kind).toBe('rejected');

    const r503 = await firstValueFrom(
      service.refundPayment(50, { amount: 10, reason: 'Retry' }, 'rf-key-3', 91),
    );
    expect(r503.kind).toBe('ambiguous');

    const rMalformedOrder = await firstValueFrom(
      service.refundPayment(50, { amount: 10, reason: 'Mismatch order' }, 'rf-key-4', 91),
    );
    expect(rMalformedOrder.kind).toBe('ambiguous');

    await expect(
      firstValueFrom(service.refundPayment(50, { amount: 0, reason: 'Zero' }, 'rf-key-5', 91)),
    ).rejects.toThrow();
    expect(postMock).toHaveBeenCalledTimes(5);
  });

  it('validates GET /api/payments/{id}/refunds/lookup exact operation lookup payload', async () => {
    const getMock = vi
      .fn()
      .mockReturnValueOnce(
        of({
          success: true,
          message: 'ok',
          data: {
            found: true,
            usedOnDifferentPayment: false,
            paymentId: 50,
            idempotencyKey: 'rf-key-1',
            refund: {
              id: 700,
              refundReference: 'RFND-700',
              paymentId: 50,
              orderId: 91,
              amount: 40,
              currency: 'USD',
              status: 'COMPLETED',
              reason: 'Damaged item',
              gatewayRefundId: 'SIM-RFND-700',
              simulated: true,
              failureReason: null,
              createdAt: '2026-12-14T10:05:00Z',
            },
          },
          timestamp: '',
        }),
      )
      .mockReturnValueOnce(
        of({
          success: true,
          message: 'ok',
          data: {
            found: false,
            usedOnDifferentPayment: false,
            paymentId: 50,
            idempotencyKey: 'rf-key-absent',
            refund: {
              id: 701,
              refundReference: 'RFND-BAD',
              paymentId: 50,
              orderId: 91,
              amount: 10,
              currency: 'USD',
              status: 'COMPLETED',
              reason: 'Contradictory',
              gatewayRefundId: null,
              simulated: true,
              failureReason: null,
              createdAt: '2026-12-14T10:05:00Z',
            },
          },
          timestamp: '',
        }),
      );
    const { service } = setup(getMock, vi.fn());

    const found = await firstValueFrom(service.lookupAdminRefundOperation(50, 'rf-key-1', 91));
    expect(found.found).toBe(true);
    expect(found.refund?.refundReference).toBe('RFND-700');

    await expect(
      firstValueFrom(service.lookupAdminRefundOperation(50, 'rf-key-absent', 91)),
    ).rejects.toThrow();
  });
});
