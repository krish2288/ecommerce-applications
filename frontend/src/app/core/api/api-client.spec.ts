import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideApiGatewayConfig } from '../config/api.config';
import { ApiError } from '../errors/api-error.model';
import { ApiClient } from './api-client';

describe('ApiClient', () => {
  let client: ApiClient;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideApiGatewayConfig({ baseUrl: 'http://localhost:8080', apiPrefix: '/api' }),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    client = TestBed.inject(ApiClient);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('sends typed GET requests with query params while omitting nullish params', () => {
    let payload: unknown;
    client
      .get<{ items: string[] }>('/products/filter', {
        params: { categoryId: 2, brand: undefined, q: null, tag: ['a', 'b'] },
      })
      .subscribe((res) => {
        payload = res.data;
      });

    const req = httpMock.expectOne(
      (r) => r.method === 'GET' && r.url === 'http://localhost:8080/api/products/filter',
    );
    expect(req.request.params.get('categoryId')).toBe('2');
    expect(req.request.params.has('brand')).toBe(false);
    expect(req.request.params.has('q')).toBe(false);
    expect(req.request.params.getAll('tag')).toEqual(['a', 'b']);

    req.flush({ success: true, message: 'OK', data: { items: ['p1'] } });
    expect(payload).toEqual({ items: ['p1'] });
  });

  it('preserves HTTP 202 status, X-Request-Id header, and Idempotency-Key metadata', () => {
    let status = 0;
    let reqId: string | null = null;
    let bodyData: { id: number; status: string } | null = null;

    client
      .postResponse<{ id: number; status: string }>(
        '/payments',
        { orderId: 10, paymentMethod: 'CARD' },
        { idempotencyKey: 'pay-key-123', headers: { 'X-Custom': 'val' } },
      )
      .subscribe((res) => {
        status = res.status;
        reqId = res.requestId;
        bodyData = res.body.data;
      });

    const req = httpMock.expectOne('http://localhost:8080/api/payments');
    expect(req.request.headers.get('Idempotency-Key')).toBe('pay-key-123');
    expect(req.request.headers.get('X-Custom')).toBe('val');

    req.flush(
      {
        success: true,
        message: 'Payment settled; order confirmation dispatch pending',
        data: { id: 44, status: 'COMPLETED' },
      },
      {
        status: 202,
        statusText: 'Accepted',
        headers: { 'X-Request-Id': 'req-202-abc' },
      },
    );

    expect(status).toBe(202);
    expect(reqId).toBe('req-202-abc');
    expect(bodyData).toEqual({ id: 44, status: 'COMPLETED' });
  });

  it('maps API-level success=false responses and nullable 204 payloads accurately', () => {
    let capturedError: unknown;
    client.put('/users/me', { firstName: 'A' }).subscribe({
      error: (err) => {
        capturedError = err;
      },
    });
    const putReq = httpMock.expectOne('http://localhost:8080/api/users/me');
    putReq.flush({ success: false, message: 'Rejected update', errorCode: 'INVALID_REQUEST', data: null });
    expect(capturedError).toBeInstanceOf(ApiError);
    expect((capturedError as ApiError).errorCode).toBe('INVALID_REQUEST');

    let deleted = false;
    client.delete('/cart').subscribe((res) => {
      deleted = res.success && res.data === null;
    });
    const delReq = httpMock.expectOne('http://localhost:8080/api/cart');
    delReq.flush(null, { status: 204, statusText: 'No Content' });
    expect(deleted).toBe(true);
  });

  it('rejects external URLs and never retries non-idempotent mutations on failure', () => {
    let rejected: unknown;
    client.get('https://evil.example/api/products').subscribe({
      error: (err) => {
        rejected = err;
      },
    });
    expect(rejected).toBeInstanceOf(Error);
    httpMock.expectNone('https://evil.example/api/products');

    let mutationErrorCount = 0;
    client.post('/orders', { shippingAddress: '123 Main' }).subscribe({
      error: () => {
        mutationErrorCount += 1;
      },
    });
    const orderReqs = httpMock.match('http://localhost:8080/api/orders');
    expect(orderReqs.length).toBe(1);
    orderReqs[0].flush(
      { success: false, message: 'Gateway timeout', errorCode: 'GATEWAY_TIMEOUT' },
      { status: 503, statusText: 'Service Unavailable' },
    );
    expect(mutationErrorCount).toBe(1);
    httpMock.expectNone('http://localhost:8080/api/orders');
  });
});
