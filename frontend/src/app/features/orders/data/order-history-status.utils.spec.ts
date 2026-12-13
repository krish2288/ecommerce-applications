import {
  describeOrderLifecycleForHistory,
  describeOrderPaymentForHistory,
  mapOrderToHistoryCard,
  resolveOrderAttentionNotice,
  resolveOrderHistoryAction,
  summarizeOrderItems,
} from './order-history-status.utils';
import { OrderDto, OrderItemDto } from './order.model';

function makeItem(id: number, overrides: Partial<OrderItemDto> = {}): OrderItemDto {
  return {
    id,
    productId: 100 + id,
    productName: `BREVIK Item ${id}`,
    productSku: id === 1 ? 'ELEC-003' : `SKU-${id}`,
    quantity: 2,
    unitPrice: 25,
    subtotal: 50,
    reservationStatus: 'RESERVED',
    ...overrides,
  };
}

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 18,
    orderNumber: 'ORD-2FE39C01',
    customerId: 10,
    totalAmount: 134.97,
    taxAmount: 24.29,
    shippingAmount: 0,
    finalAmount: 159.26,
    orderStatus: 'CONFIRMED',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '101 Harbor Lane Suite 500',
    failureReason: null,
    items: [makeItem(1), makeItem(2), makeItem(3), makeItem(4)],
    createdAt: '2026-12-13T18:11:21',
    ...overrides,
  };
}

describe('order-history-status.utils', () => {
  it('maps supported lifecycle statuses accurately and handles unsupported statuses safely', () => {
    expect(describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'CONFIRMED' })).label).toBe(
      'Order confirmed',
    );
    expect(describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'PROCESSING' })).label).toBe(
      'Order processing',
    );
    expect(describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'SHIPPED' })).label).toBe(
      'Shipped',
    );
    expect(
      describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'OUT_FOR_DELIVERY' })).label,
    ).toBe('Out for delivery');
    expect(describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'DELIVERED' })).label).toBe(
      'Delivered',
    );
    expect(describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'CANCELLED' })).label).toBe(
      'Cancelled',
    );
    expect(describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'FAILED' })).label).toBe(
      'Order failed',
    );
    expect(
      describeOrderLifecycleForHistory(makeOrder({ orderStatus: 'WEIRD_FUTURE_STATUS' })).label,
    ).toBe('Status unrecognized');
  });

  it('keeps lifecycle and payment labels distinct and never labels FAILED inventory failures as payment failures', () => {
    const unpaidEligible = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'NONE',
      inventoryStatus: 'RESERVED',
      reconciliationStatus: 'NONE',
    });
    expect(describeOrderLifecycleForHistory(unpaidEligible).label).toBe('Pending confirmation');
    expect(describeOrderPaymentForHistory(unpaidEligible).label).toBe('Awaiting payment');
    expect(resolveOrderHistoryAction(unpaidEligible).label).toBe('Review & Pay Order');

    const inventoryPending = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'NONE',
      inventoryStatus: 'PENDING',
      reconciliationStatus: 'NONE',
    });
    expect(resolveOrderHistoryAction(inventoryPending)).toEqual({
      kind: 'status-only',
      label: 'View Order Details',
      route: ['/account/orders', 18],
      isPrimary: false,
    });

    const nonPaymentFailed = makeOrder({
      orderStatus: 'FAILED',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'NONE',
      inventoryStatus: 'FAILED',
      reconciliationStatus: 'NONE',
      failureReason: 'Stock allocation timed out',
    });
    expect(describeOrderLifecycleForHistory(nonPaymentFailed).label).toBe('Order failed');
    expect(describeOrderPaymentForHistory(nonPaymentFailed).label).toBe('No charge recorded');
    expect(resolveOrderAttentionNotice(nonPaymentFailed)?.message).toBe(
      'Stock allocation timed out',
    );
    expect(resolveOrderHistoryAction(nonPaymentFailed).kind).toBe('status-only');
  });

  it('keeps payment claim anomalies, reconciliation warnings, and routes safe without replacement charge', () => {
    const unknownOrder = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'UNKNOWN',
      inventoryStatus: 'RESERVED',
    });
    expect(describeOrderLifecycleForHistory(unknownOrder).label).toBe('Pending reconciliation');
    expect(describeOrderPaymentForHistory(unknownOrder).label).toBe('Payment outcome unconfirmed');
    expect(resolveOrderAttentionNotice(unknownOrder)?.message).toContain(
      'before attempting any new charge',
    );
    expect(resolveOrderHistoryAction(unknownOrder)).toEqual({
      kind: 'payment-status',
      label: 'Check Payment Status',
      route: ['/checkout/payment', 18],
      isPrimary: false,
    });

    const activeOrder = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'ACTIVE',
      inventoryStatus: 'RESERVED',
    });
    expect(describeOrderLifecycleForHistory(activeOrder).label).toBe(
      'Pending payment completion',
    );
    expect(describeOrderPaymentForHistory(activeOrder).label).toBe('Payment attempt in progress');
    expect(resolveOrderHistoryAction(activeOrder).kind).toBe('payment-status');

    const syncPendingOrder = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'COMPLETED',
      inventoryStatus: 'RESERVED',
      reconciliationStatus: 'INVENTORY_RECONCILIATION_REQUIRED',
    });
    expect(describeOrderLifecycleForHistory(syncPendingOrder).label).toBe('Pending order sync');
    expect(describeOrderPaymentForHistory(syncPendingOrder).label).toBe(
      'Payment recorded — order synchronization pending',
    );
    expect(resolveOrderAttentionNotice(syncPendingOrder)?.message).toContain(
      'Order processing requires review',
    );
    expect(resolveOrderHistoryAction(syncPendingOrder).route).toEqual([
      '/orders',
      18,
      'confirmation',
    ]);

    const failedOrder = makeOrder({
      orderStatus: 'FAILED',
      paymentStatus: 'FAILED',
      paymentClaimStatus: 'FAILED',
      inventoryStatus: 'RESERVED',
    });
    expect(resolveOrderAttentionNotice(failedOrder)?.message).toContain(
      'release is still synchronizing',
    );
    expect(resolveOrderHistoryAction(failedOrder)).toEqual({
      kind: 'status-only',
      label: 'View Order Details',
      route: ['/account/orders', 18],
      isPrimary: false,
    });

    const unpaidOrder = makeOrder({
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      paymentClaimStatus: 'NONE',
      inventoryStatus: 'RESERVED',
    });
    expect(resolveOrderHistoryAction(unpaidOrder)).toEqual({
      kind: 'review-order',
      label: 'Review & Pay Order',
      route: ['/checkout/order', 18],
      isPrimary: true,
    });
  });

  it('summarizes embedded item line count, total units, preview slice, missing images, and absent items cleanly', () => {
    const summary = summarizeOrderItems(makeOrder());
    expect(summary.hasEmbeddedItems).toBe(true);
    expect(summary.lineCount).toBe(4);
    expect(summary.totalUnits).toBe(8);
    expect(summary.previewItems.length).toBe(2);
    expect(summary.remainingLinesCount).toBe(2);

    const cardVm = mapOrderToHistoryCard(makeOrder({ items: [] }));
    expect(cardVm.itemsSummary.hasEmbeddedItems).toBe(false);
    expect(cardVm.itemsSummary.lineCount).toBe(0);
    expect(cardVm.itemsSummary.totalUnits).toBe(0);
  });
});
