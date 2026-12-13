import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiError } from '../../../core/errors/api-error.model';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDto } from '../../orders/data/order.model';
import {
  ReservationMonitorService,
  ReservationPollEvent,
} from './reservation-monitor.service';

function orderWithStatus(
  inv: OrderDto['inventoryStatus'],
  status: OrderDto['orderStatus'] = 'PENDING',
): OrderDto {
  return {
    id: 50,
    orderNumber: 'ORD-50',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: status,
    paymentStatus: 'PENDING',
    inventoryStatus: inv,
    shippingAddress: '420 Mercer St',
    failureReason: inv === 'FAILED' ? 'Out of stock' : null,
    items: [],
    createdAt: '2026-12-13T12:00:00Z',
  };
}

describe('ReservationMonitorService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('transitions PENDING -> PARTIALLY_RESERVED -> RESERVED without overlapping GETs and stops', () => {
    const delayedFirst = new Subject<OrderDto>();
    const getOrderById = vi
      .fn()
      .mockReturnValueOnce(delayedFirst.asObservable())
      .mockReturnValueOnce(of(orderWithStatus('PARTIALLY_RESERVED')))
      .mockReturnValueOnce(of(orderWithStatus('RESERVED')));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ReservationMonitorService,
        { provide: OrderApiService, useValue: { getOrderById } },
      ],
    });

    const service = TestBed.inject(ReservationMonitorService);
    const events: ReservationPollEvent[] = [];

    service.startMonitoring(50, (ev) => events.push(ev), {
      initialDelayMs: 100,
      intervalMs: 100,
      maxPolls: 10,
    });

    // First timer fires; keep GET open across second timer tick -> exhaustMap ignores overlap
    vi.advanceTimersByTime(100);
    expect(getOrderById).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(getOrderById).toHaveBeenCalledTimes(1);

    delayedFirst.next(orderWithStatus('PENDING'));
    delayedFirst.complete();

    vi.advanceTimersByTime(100);
    expect(getOrderById).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(100);
    expect(getOrderById).toHaveBeenCalledTimes(3);

    // RESERVED is terminal for monitoring; further ticks must not poll
    vi.advanceTimersByTime(500);
    expect(getOrderById).toHaveBeenCalledTimes(3);

    expect(events.map((e) => (e.kind === 'order-updated' ? e.order.inventoryStatus : e.kind))).toEqual([
      'PENDING',
      'PARTIALLY_RESERVED',
      'RESERVED',
    ]);
  });

  it('emits timed-out when bounded maxPolls expires and handles transient GET failures safely', () => {
    const serviceDown = new ApiError({
      kind: 'GATEWAY',
      status: 503,
      errorCode: 'UNAVAILABLE',
      message: 'Gateway busy',
      fieldErrors: null,
      requestId: null,
      timestamp: null,
      path: '/api/orders/50',
      isNetworkError: false,
    });

    const getOrderById = vi
      .fn()
      .mockReturnValueOnce(throwError(() => serviceDown))
      .mockReturnValueOnce(of(orderWithStatus('PENDING')))
      .mockReturnValueOnce(of(orderWithStatus('PENDING')));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ReservationMonitorService,
        { provide: OrderApiService, useValue: { getOrderById } },
      ],
    });

    const service = TestBed.inject(ReservationMonitorService);
    const events: ReservationPollEvent[] = [];
    service.startMonitoring(50, (ev) => events.push(ev), {
      initialDelayMs: 50,
      intervalMs: 50,
      maxPolls: 3,
      maxConsecutiveErrors: 3,
    });

    vi.advanceTimersByTime(250);
    expect(events.some((e) => e.kind === 'transient-error')).toBe(true);
    expect(events.at(-1)?.kind).toBe('timed-out');
  });
});
