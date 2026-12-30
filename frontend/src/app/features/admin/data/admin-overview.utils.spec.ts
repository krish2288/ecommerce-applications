import {
  validateCategoriesSummary,
  validateFailedNotificationsSummary,
  validateLowStockSummary,
  validateOrderDashboardStats,
  validatePaymentStats,
  validateProductsSummary,
} from './admin-overview.utils';

describe('admin-overview.utils', () => {
  it('validates genuine zero counts while rejecting malformed or inconsistent payloads', () => {
    expect(
      validateProductsSummary({
        content: [],
        number: 0,
        size: 1,
        totalElements: 0,
        totalPages: 0,
        first: true,
        last: true,
        empty: true,
      }),
    ).toEqual({ activeProductsCount: 0 });
    expect(validateProductsSummary(null)).toBeNull();
    expect(
      validateProductsSummary({
        content: [{}] as never[],
        number: 0,
        size: 1,
        totalElements: 0,
        totalPages: 1,
        first: true,
        last: true,
        empty: false,
      }),
    ).toBeNull();

    expect(validateCategoriesSummary([])).toEqual({
      activeCategoriesCount: 0,
      sampleCategoryNames: [],
    });
    expect(
      validateCategoriesSummary([
        { id: 1, name: 'Audio', description: null, status: 'ACTIVE', createdAt: '' },
        { id: 1, name: 'Duplicate', description: null, status: 'ACTIVE', createdAt: '' },
      ]),
    ).toBeNull();
  });

  it('validates order, inventory, payment, and failed notification contracts strictly', () => {
    expect(
      validateOrderDashboardStats({
        totalOrders: 0,
        pendingOrders: 0,
        confirmedOrders: 0,
        processingOrders: 0,
        shippedOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        failedOrders: 0,
      }),
    ).toBeTruthy();

    expect(
      validateOrderDashboardStats({
        totalOrders: 2,
        pendingOrders: 3,
        confirmedOrders: 0,
        processingOrders: 0,
        shippedOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        failedOrders: 0,
      }),
    ).toBeNull();

    expect(
      validateLowStockSummary({ number: 0, size: 5, totalElements: 1, totalPages: 1, first: true, last: true, empty: false, content: [
        {
          id: 1,
          productId: 12,
          sku: 'ELEC-005',
          availableQuantity: 2,
          reservedQuantity: 1,
          reorderLevel: 5,
          warehouseLocation: 'WH-01',
          stockStatus: 'LOW_STOCK',
          updatedAt: null,
        },
      ] }),
    ).toEqual(expect.objectContaining({ lowStockCount: 1 }));
    expect(validateLowStockSummary({ number: 0, size: 5, totalElements: 1, totalPages: 1, first: true, last: true, empty: false, content: [{ productId: -1 }] as never[] })).toBeNull();

    expect(
      validatePaymentStats({
        totalPayments: 10,
        successfulPayments: 6,
        failedPayments: 2,
        pendingPayments: 1,
        refundedPayments: 1,
      }),
    ).toBeTruthy();
    expect(
      validatePaymentStats({
        totalPayments: 5,
        successfulPayments: 4,
        failedPayments: 3,
        pendingPayments: 0,
        refundedPayments: 0,
      }),
    ).toBeNull();

    expect(
      validateFailedNotificationsSummary({
        content: [
          {
            id: 90,
            customerId: 10,
            orderId: 50,
            type: 'ORDER_SHIPPED',
            channel: 'EMAIL',
            title: 'Delivery failed',
            message: 'Simulated bounce',
            readStatus: false,
            deliveryStatus: 'FAILED',
            attemptCount: 2,
            simulated: true,
            failureReason: 'Simulated failure',
            lastAttemptAt: '2026-12-13T10:00:00Z',
            deliveredAt: null,
            readAt: null,
            createdAt: '2026-12-13T10:00:00Z',
          },
        ],
        number: 0,
        size: 1,
        totalElements: 3,
        totalPages: 3,
        first: true,
        last: false,
        empty: false,
      }),
    ).toEqual(
      expect.objectContaining({
        failedDeliveryCount: 3,
        includesSimulatedDelivery: true,
      }),
    );

    // Omitted backend lifecycle states (e.g. OUT_FOR_DELIVERY; UNKNOWN / REFUND_PENDING / REFUND_FAILED)
    expect(
      validateOrderDashboardStats({
        totalOrders: 10,
        pendingOrders: 2,
        confirmedOrders: 2,
        processingOrders: 1,
        shippedOrders: 1,
        deliveredOrders: 1,
        cancelledOrders: 1,
        failedOrders: 1,
      }),
    ).toEqual(expect.objectContaining({ unbucketedOrdersCount: 1 }));

    expect(
      validatePaymentStats({
        totalPayments: 10,
        successfulPayments: 5,
        failedPayments: 1,
        pendingPayments: 1,
        refundedPayments: 1,
      }),
    ).toEqual(expect.objectContaining({ unbucketedPaymentsCount: 2 }));
  });

  it('uses the full low-stock count while rendering only the first five products', () => {
    const content = Array.from({ length: 5 }, (_, id) => ({
      id: id + 1, productId: id + 1, sku: 'Item-' + id, availableQuantity: 1,
      reservedQuantity: 0, reorderLevel: 2, stockStatus: 'LOW_STOCK' as const,
      warehouseLocation: null, updatedAt: null,
    }));
    const page = { content, number: 0, size: 5, totalElements: 43, totalPages: 9,
      first: true, last: false, empty: false };
    expect(validateLowStockSummary(page)).toEqual({ lowStockCount: 43, previewItems: content });
    expect(validateLowStockSummary({ ...page, totalElements: 4 })).toBeNull();
  });
});
