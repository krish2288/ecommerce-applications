import { OrderDashboardStatsDto, OrderDto } from '../../orders/data/order.model';
import {
  evaluateAdminOrderTransitions,
  parseAdminOrderQueryParams,
  parseStrictPositiveOrderId,
  serializeAdminOrderQueryParams,
  validateAdminOrderPage,
  validateAdminOrderStats,
} from './admin-order.utils';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 101,
    orderNumber: 'ORD-20261214-0101',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, NY',
    failureReason: null,
    createdAt: '2026-12-14T10:00:00Z',
    items: [
      {
        id: 1,
        productId: 5,
        productName: 'Mechanical Keyboard',
        productSku: 'ELEC-005',
        quantity: 1,
        unitPrice: 100,
        subtotal: 100,
        reservationStatus: 'CONFIRMED',
      },
    ],
    ...overrides,
  };
}

describe('admin-order.utils', () => {
  it('strictly parses positive order IDs and rejects invalid values', () => {
    expect(parseStrictPositiveOrderId(42)).toBe(42);
    expect(parseStrictPositiveOrderId(' 42 ')).toBe(42);
    expect(parseStrictPositiveOrderId('0')).toBeNull();
    expect(parseStrictPositiveOrderId('-5')).toBeNull();
    expect(parseStrictPositiveOrderId('12abc')).toBeNull();
    expect(parseStrictPositiveOrderId('9007199254740993')).toBeNull();
  });

  it('normalizes and serializes URL query parameters cleanly', () => {
    const parsed = parseAdminOrderQueryParams({
      mode: 'unknown',
      q: 'ignored',
      page: '-2',
      size: '999',
    });
    expect(parsed.needsNormalization).toBe(true);
    expect(parsed.query).toEqual({ mode: 'all', q: '', page: 0, size: 20 });

    const serializedDefault = serializeAdminOrderQueryParams(parsed.query);
    expect(serializedDefault).toEqual({});

    const custom = serializeAdminOrderQueryParams({
      mode: 'customer-id',
      q: '10',
      page: 2,
      size: 50,
    });
    expect(custom).toEqual({ mode: 'customer-id', q: '10', page: '2', size: '50' });
  });

  it('validates server order pages and stats including OUT_FOR_DELIVERY unbucketed remainder', () => {
    const validStats: OrderDashboardStatsDto = {
      totalOrders: 12,
      pendingOrders: 2,
      confirmedOrders: 3,
      processingOrders: 1,
      shippedOrders: 2,
      deliveredOrders: 1,
      cancelledOrders: 1,
      failedOrders: 1,
    };
    const statsSummary = validateAdminOrderStats(validStats);
    expect(statsSummary?.unbucketedOrdersCount).toBe(1);

    expect(
      validateAdminOrderStats({
        ...validStats,
        totalOrders: 5,
      }),
    ).toBeNull();

    const page = validateAdminOrderPage({
      content: [makeOrder()],
      totalElements: 1,
      totalPages: 1,
      number: 0,
      size: 20,
      first: true,
      last: true,
      empty: false,
    });
    expect(page?.content.length).toBe(1);

    // Duplicate IDs or invalid totals fail validation
    expect(
      validateAdminOrderPage({
        content: [makeOrder({ id: 5 }), makeOrder({ id: 5 })],
        totalElements: 2,
        totalPages: 1,
        number: 0,
        size: 20,
        first: true,
        last: true,
        empty: false,
      }),
    ).toBeNull();
  });

  it('enforces ALLOWED_TRANSITIONS, paid-order cancel block, reconciliation block, and unresolved lock', () => {
    const confirmed = makeOrder({ orderStatus: 'CONFIRMED' });
    const txConfirmed = evaluateAdminOrderTransitions(confirmed, false);
    expect(txConfirmed.nextStep?.targetStatus).toBe('PROCESSING');
    expect(txConfirmed.cancelAction).toBeNull();
    expect(txConfirmed.paidCancelBlocked).toBe(true);

    const outForDelivery = makeOrder({ orderStatus: 'OUT_FOR_DELIVERY' });
    expect(evaluateAdminOrderTransitions(outForDelivery, false).nextStep?.targetStatus).toBe(
      'DELIVERED',
    );

    const delivered = makeOrder({ orderStatus: 'DELIVERED' });
    expect(evaluateAdminOrderTransitions(delivered, false).nextStep).toBeNull();
    expect(evaluateAdminOrderTransitions(delivered, false).paidCancelBlocked).toBe(true);

    const reconBlocked = makeOrder({
      orderStatus: 'CONFIRMED',
      reconciliationStatus: 'INVENTORY_RECONCILIATION_REQUIRED',
    });
    const txRecon = evaluateAdminOrderTransitions(reconBlocked, false);
    expect(txRecon.reconciliationBlocked).toBe(true);
    expect(txRecon.nextStep).toBeNull();

    const reservedConfirmed = makeOrder({
      orderStatus: 'CONFIRMED',
      inventoryStatus: 'RESERVED',
    });
    const txReservedConfirmed = evaluateAdminOrderTransitions(reservedConfirmed, false);
    expect(txReservedConfirmed.nextStep).toBeNull();
    expect(txReservedConfirmed.blockedReason).toContain('Waiting for inventory confirmation');

    const partialConfirmed = makeOrder({
      orderStatus: 'CONFIRMED',
      inventoryStatus: 'PARTIALLY_CONFIRMED',
    });
    const txPartialConfirmed = evaluateAdminOrderTransitions(partialConfirmed, false);
    expect(txPartialConfirmed.nextStep).toBeNull();
    expect(txPartialConfirmed.blockedReason).toContain('Waiting for inventory confirmation');

    const unpaidPending = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'NONE',
      inventoryStatus: 'RESERVED',
    });
    const txPending = evaluateAdminOrderTransitions(unpaidPending, false);
    expect(txPending.nextStep).toBeNull();
    expect(txPending.cancelAction?.targetStatus).toBe('CANCELLED');
    expect(txPending.paidCancelBlocked).toBe(false);

    const activeClaimPending = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'ACTIVE',
      inventoryStatus: 'RESERVED',
    });
    expect(evaluateAdminOrderTransitions(activeClaimPending, false).cancelAction).toBeNull();

    const refunded = makeOrder({
      orderStatus: 'CONFIRMED',
      paymentStatus: 'REFUNDED',
    });
    expect(evaluateAdminOrderTransitions(refunded, false).nextStep).toBeNull();

    expect(evaluateAdminOrderTransitions(confirmed, true).nextStep).toBeNull();
  });
});
