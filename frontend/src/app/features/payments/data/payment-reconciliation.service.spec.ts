import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { OrderApiService } from '../../orders/data/order-api.service';
import { OrderDto } from '../../orders/data/order.model';
import { PaymentApiService } from './payment-api.service';
import { PaymentDto, PaymentLookupOutcome } from './payment.model';
import {
  PaymentReconciliationEvent,
  PaymentReconciliationService,
} from './payment-reconciliation.service';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 91,
    orderNumber: 'ORD-091',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'PENDING',
    paymentStatus: 'PENDING',
    paymentClaimStatus: 'ACTIVE',
    inventoryStatus: 'RESERVED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street',
    failureReason: null,
    items: [],
    createdAt: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-1',
    orderId: 91,
    customerId: 10,
    amount: 118,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 118,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-1',
    simulated: true,
    provider: 'SIMULATED_GATEWAY',
    eventDispatchStatus: 'FAILED',
    eventError: null,
    transactionDate: null,
    failureReason: null,
    createdAt: null,
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

describe('PaymentReconciliationService', () => {
  it('polls until payment + order + inventory reach CONFIRMED without overlapping requests', async () => {
    const getOrderById = vi
      .fn()
      .mockReturnValueOnce(of(makeOrder({ orderStatus: 'CONFIRMED', paymentStatus: 'COMPLETED', paymentClaimStatus: 'COMPLETED', inventoryStatus: 'RESERVED' })))
      .mockReturnValueOnce(of(makeOrder({ orderStatus: 'CONFIRMED', paymentStatus: 'COMPLETED', paymentClaimStatus: 'COMPLETED', inventoryStatus: 'CONFIRMED' })));
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValueOnce(of<PaymentLookupOutcome>({ kind: 'found', payment: makePayment({ eventDispatchStatus: 'FAILED' }) }))
      .mockReturnValueOnce(of<PaymentLookupOutcome>({ kind: 'found', payment: makePayment({ eventDispatchStatus: 'SENT' }) }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentReconciliationService,
        { provide: OrderApiService, useValue: { getOrderById } },
        { provide: PaymentApiService, useValue: { lookupPaymentByOrderId } },
      ],
    });

    const monitor = TestBed.inject(PaymentReconciliationService);
    const events: PaymentReconciliationEvent[] = [];

    await new Promise<void>((resolve) => {
      monitor.startMonitoring(
        91,
        (evt) => {
          events.push(evt);
          if (evt.kind === 'snapshot' && evt.terminal) {
            resolve();
          }
        },
        { initialDelayMs: 5, intervalMs: 10, maxPolls: 5 },
      );
    });

    expect(events.length).toBe(2);
    expect(events[0].kind === 'snapshot' && events[0].terminal).toBe(false);
    expect(events[1].kind === 'snapshot' && events[1].terminal).toBe(true);
  });

  it('halts cleanly after maxPolls timeout or consecutive read errors', async () => {
    const getOrderById = vi.fn().mockReturnValue(of(makeOrder()));
    const lookupPaymentByOrderId = vi
      .fn()
      .mockReturnValue(of<PaymentLookupOutcome>({ kind: 'found', payment: makePayment({ eventDispatchStatus: 'FAILED' }) }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentReconciliationService,
        { provide: OrderApiService, useValue: { getOrderById } },
        { provide: PaymentApiService, useValue: { lookupPaymentByOrderId } },
      ],
    });

    const monitor = TestBed.inject(PaymentReconciliationService);
    const events: PaymentReconciliationEvent[] = [];

    await new Promise<void>((resolve) => {
      monitor.startMonitoring(
        91,
        (evt) => {
          events.push(evt);
          if (evt.kind === 'timed-out') {
            resolve();
          }
        },
        { initialDelayMs: 5, intervalMs: 8, maxPolls: 2 },
      );
    });

    expect(events.some((e) => e.kind === 'timed-out')).toBe(true);
    expect(getOrderById).toHaveBeenCalledTimes(2);
  });

  it('stops on 3 consecutive read failures without throwing unhandled errors', async () => {
    const getOrderById = vi.fn().mockReturnValue(throwError(() => new Error('Network down')));
    const lookupPaymentByOrderId = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        PaymentReconciliationService,
        { provide: OrderApiService, useValue: { getOrderById } },
        { provide: PaymentApiService, useValue: { lookupPaymentByOrderId } },
      ],
    });

    const monitor = TestBed.inject(PaymentReconciliationService);
    const events: PaymentReconciliationEvent[] = [];

    await new Promise<void>((resolve) => {
      monitor.startMonitoring(
        91,
        (evt) => {
          events.push(evt);
          if (evt.kind === 'status-unavailable') {
            resolve();
          }
        },
        { initialDelayMs: 5, intervalMs: 8, maxPolls: 10, maxConsecutiveErrors: 3 },
      );
    });

    expect(events.filter((e) => e.kind === 'transient-error').length).toBe(2);
    expect(events.some((e) => e.kind === 'status-unavailable')).toBe(true);
  });
});
