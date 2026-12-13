import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { CartApiService } from './cart-api.service';
import { CartDto } from './cart.model';

describe('CartApiService', () => {
  const sampleCart: CartDto = {
    id: 4,
    customerId: 12,
    items: [
      {
        id: 11,
        productId: 1,
        productName: 'Wireless Bluetooth Headphones',
        productSku: 'ELEC-001',
        unitPrice: 134.99,
        quantity: 2,
        subtotal: 269.98,
        imageUrl: null,
      },
    ],
    subtotal: 269.98,
    totalItems: 2,
  };

  it('calls GET, POST, PUT, and DELETE /cart endpoints cleanly with exact DTOs', () => {
    const getSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCart, timestamp: '' }));
    const postSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCart, timestamp: '' }));
    const putSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCart, timestamp: '' }));
    const deleteSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/cart') {
        return of({ success: true, message: 'Cart cleared', data: null, timestamp: '' });
      }
      return of({
        success: true,
        message: 'Removed',
        data: { ...sampleCart, items: [], subtotal: 0, totalItems: 0 },
        timestamp: '',
      });
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ApiClient,
          useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy },
        },
      ],
    });

    const service = TestBed.inject(CartApiService);

    service.getCart().subscribe((cart) => {
      expect(cart?.totalItems).toBe(2);
    });
    expect(getSpy).toHaveBeenCalledWith('/cart');

    service.addItem(1, 2).subscribe((cart) => {
      expect(cart.subtotal).toBe(269.98);
    });
    expect(postSpy).toHaveBeenCalledWith('/cart/items', { productId: 1, quantity: 2 });

    service.updateItem(1, 3).subscribe();
    expect(putSpy).toHaveBeenCalledWith('/cart/items/1', { quantity: 3 });

    service.removeItem(1).subscribe((cart) => {
      expect(cart.items.length).toBe(0);
    });
    expect(deleteSpy).toHaveBeenCalledWith('/cart/items/1');

    let cleared = false;
    service.clearCart().subscribe(() => {
      cleared = true;
    });
    expect(deleteSpy).toHaveBeenCalledWith('/cart');
    expect(cleared).toBe(true);
  });

  it('rejects invalid product IDs and out-of-range quantities before dispatching HTTP calls', () => {
    const postSpy = vi.fn();
    const putSpy = vi.fn();
    const deleteSpy = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ApiClient,
          useValue: { get: vi.fn(), post: postSpy, put: putSpy, delete: deleteSpy },
        },
      ],
    });

    const service = TestBed.inject(CartApiService);

    service.addItem(0, 1).subscribe({ error: () => undefined });
    service.addItem(1, 0).subscribe({ error: () => undefined });
    service.addItem(1, 1001).subscribe({ error: () => undefined });
    service.updateItem(1, 1.5).subscribe({ error: () => undefined });
    service.updateItem(-2, 1).subscribe({ error: () => undefined });
    service.removeItem(0).subscribe({ error: () => undefined });

    expect(postSpy).not.toHaveBeenCalled();
    expect(putSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
  });
});
