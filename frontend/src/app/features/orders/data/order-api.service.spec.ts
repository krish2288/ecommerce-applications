import { HttpHeaders } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { OrderApiService } from './order-api.service';

describe('OrderApiService', () => {
  function setup() {
    const postResponse = vi.fn().mockReturnValue(
      of({
        status: 201,
        headers: new HttpHeaders(),
        requestId: 'req-1',
        body: {
          success: true,
          message: 'Order placed',
          data: {
            id: 42,
            orderNumber: 'ORD-1234',
            customerId: 10,
            totalAmount: 100,
            taxAmount: 18,
            shippingAmount: 0,
            finalAmount: 118,
            orderStatus: 'PENDING',
            paymentStatus: 'PENDING',
            inventoryStatus: 'PENDING',
            shippingAddress: '420 Mercer St',
            failureReason: null,
            items: [],
            createdAt: '2026-12-13T12:00:00Z',
          },
        },
      }),
    );
    const get = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: {} }));
    const put = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: {} }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        OrderApiService,
        { provide: ApiClient, useValue: { postResponse, get, put } },
      ],
    });

    return {
      service: TestBed.inject(OrderApiService),
      postResponse,
      get,
      put,
    };
  }

  it('sends cart and Buy Now orders with stable Idempotency-Key header and zero client prices or customerId', async () => {
    const { service, postResponse } = setup();

    await firstValueFrom(
      service.createOrder({ shippingAddress: '  420 Mercer St  ' }, 'key-uuid-1'),
    );
    expect(postResponse).toHaveBeenCalledWith(
      '/orders',
      { shippingAddress: '420 Mercer St' },
      { idempotencyKey: 'key-uuid-1' },
    );

    const cartSentBody = postResponse.mock.calls[0][1] as Record<string, unknown>;
    expect(cartSentBody['customerId']).toBeUndefined();
    expect(cartSentBody['finalAmount']).toBeUndefined();
    expect(cartSentBody['idempotencyKey']).toBeUndefined();

    await firstValueFrom(
      service.createOrder(
        { shippingAddress: '420 Mercer St', items: [{ productId: 2, quantity: 3 }] },
        'key-uuid-2',
      ),
    );
    expect(postResponse).toHaveBeenCalledWith(
      '/orders',
      { shippingAddress: '420 Mercer St', items: [{ productId: 2, quantity: 3 }] },
      { idempotencyKey: 'key-uuid-2' },
    );
  });

  it('invokes verified order read and cancellation endpoints and rejects invalid IDs', async () => {
    const { service, get, put } = setup();

    await firstValueFrom(service.getOrderById(15));
    expect(get).toHaveBeenCalledWith('/orders/15');

    await firstValueFrom(service.getMyOrders(0, 5));
    expect(get).toHaveBeenCalledWith('/orders/my', { params: { page: 0, size: 5 } });

    await firstValueFrom(service.getOrderByNumber('ORD-900'));
    expect(get).toHaveBeenCalledWith('/orders/number/ORD-900');

    await firstValueFrom(service.getOrderItems(15));
    expect(get).toHaveBeenCalledWith('/orders/15/items');

    await firstValueFrom(service.cancelOrder(15));
    expect(put).toHaveBeenCalledWith('/orders/15/cancel', {});

    await expect(firstValueFrom(service.getOrderById(0))).rejects.toThrow('Invalid order');
    await expect(firstValueFrom(service.createOrder({ shippingAddress: 'Addr' }, ''))).rejects.toThrow(
      'Idempotency-Key',
    );
  });

  it('invokes admin order listing, customer lookup, and status update with strict validation', async () => {
    const { service, get, put } = setup();

    await firstValueFrom(service.getAllOrders(1, 20));
    expect(get).toHaveBeenCalledWith('/orders', { params: { page: 1, size: 20 } });

    await firstValueFrom(service.getOrdersByCustomerId(10, 0, 15));
    expect(get).toHaveBeenCalledWith('/orders/customer/10', { params: { page: 0, size: 15 } });

    await firstValueFrom(service.updateOrderStatus(42, 'PROCESSING'));
    expect(put).toHaveBeenCalledWith('/orders/42/status', { orderStatus: 'PROCESSING' });

    await expect(firstValueFrom(service.getOrdersByCustomerId(0))).rejects.toThrow('Invalid customer');
    await expect(firstValueFrom(service.updateOrderStatus(-5, 'SHIPPED'))).rejects.toThrow(
      'Invalid order',
    );
  });
});
