import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  calculateOrderTotalsCents,
  createAndPayOrderViaApi,
  createProductWithStockViaAdminApi,
  createReservedOrderViaApi,
  queryQaMysqlRows,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  signInViaUi,
  uniqueTag,
  waitForCondition,
  withQaOutage,
} from '../helpers/qa-env.mjs';

test.describe.serial('Kafka Broker, Gateway Downstream & Isolated MySQL Failure Recovery', () => {
  test('Kafka interruption distinguishes non-outbox ORDER_CREATED retry vs automatic Payment outbox replay on restart', async ({
    request,
  }) => {
    const admin = await registerAndPromoteAdmin(request, 'rec-kfk-adm');
    const customerA = await registerCustomerViaApi(request, 'rec-kfk-a');
    const customerB = await registerCustomerViaApi(request, 'rec-kfk-b');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Recovery Kafka Item ${uniqueTag('k')}`,
      sku: uniqueTag('RKFK').toUpperCase(),
      price: 50,
      initialStock: 10,
    });

    // Reserve Order B before broker outage so payment can run during outage via durable outbox.
    const reservedOrderB = await createReservedOrderViaApi(request, customerB.token, prod.id, 1);
    expect(reservedOrderB.inventoryStatus).toBe('RESERVED');

    const invBeforeOutage = queryQaMysqlRows(
      `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
    );
    expect(invBeforeOutage[0]).toEqual(['9', '1']);

    const orderAKey = uniqueTag('kfk-ord-a');
    const payBKey = uniqueTag('kfk-pay-b');

    await withQaOutage('kafka', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=kafka');

      // Path A: Non-outbox ORDER_CREATED fails publish with 503 EVENT_PUBLISH_FAILED and leaves order recoverable by idempotency key.
      const orderARes = await request.post(`${BASE_URL}/api/orders`, {
        headers: {
          authorization: `Bearer ${customerA.token}`,
          'Idempotency-Key': orderAKey,
        },
        data: {
          shippingAddress: 'Nikola Tesla, 300 Broker Way, Seattle, WA 98101, US (+15550101234)',
          items: [{ productId: prod.id, quantity: 1 }],
        },
      });
      expect(orderARes.status()).toBe(503);
      expect((await orderARes.json())?.errorCode).toBe('EVENT_PUBLISH_FAILED');

      const orderADuring = queryQaMysqlRows(
        `SELECT id, order_status, inventory_status, failure_reason FROM ecommerce_order_qa.orders WHERE customer_id = ${Number(customerA.userId)};`,
      );
      expect(orderADuring).toHaveLength(1);
      const orderAId = Number(orderADuring[0][0]);
      expect(orderADuring[0][1]).toBe('PENDING');
      expect(orderADuring[0][2]).toBe('PENDING');
      expect(orderADuring[0][3]).toContain('Event broker unavailable');

      const outboxA = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_order_qa.order_outbox_events WHERE aggregate_id = ${orderAId};`,
      );
      expect(Number(outboxA[0][0])).toBe(0);

      // Path B: Outbox-backed PAYMENT_COMPLETED returns 202 Accepted with eventDispatchStatus=FAILED while broker is offline.
      const payBRes = await request.post(`${BASE_URL}/api/payments`, {
        headers: {
          authorization: `Bearer ${customerB.token}`,
          'Idempotency-Key': payBKey,
        },
        data: {
          orderId: reservedOrderB.id,
          amount: reservedOrderB.finalAmount,
          currency: 'INR',
          paymentMethod: 'CARD',
        },
      });
      expect(payBRes.status()).toBe(202);
      const payBData = (await payBRes.json()).data;
      expect(payBData.status).toBe('COMPLETED');
      expect(payBData.eventDispatchStatus).toBe('FAILED');

      const outboxB = queryQaMysqlRows(
        `SELECT event_type, status FROM ecommerce_payment_qa.payment_outbox_events WHERE aggregate_id = ${Number(payBData.id)};`,
      );
      expect(outboxB.length).toBeGreaterThanOrEqual(1);
      expect(outboxB[0][0]).toBe('PAYMENT_COMPLETED');
      expect(outboxB[0][1]).not.toBe('SENT');

      const orderBDuring = queryQaMysqlRows(
        `SELECT order_status, payment_status, inventory_status FROM ecommerce_order_qa.orders WHERE id = ${Number(reservedOrderB.id)};`,
      );
      expect(orderBDuring[0]).toEqual(['PENDING', 'PENDING', 'RESERVED']);

      // Restart Kafka KRaft preserving topics, partitions, and broker storage.
      const startOut = restart();
      expect(startOut).toContain('target=kafka');

      // Verify automatic outbox recovery for Order B -> Order CONFIRMED -> Inventory deducted.
      await waitForCondition(
        async () => {
          const ob = queryQaMysqlRows(
            `SELECT status FROM ecommerce_payment_qa.payment_outbox_events WHERE aggregate_id = ${Number(payBData.id)} AND event_type = 'PAYMENT_COMPLETED';`,
          );
          const ordB = queryQaMysqlRows(
            `SELECT order_status, payment_status, inventory_status FROM ecommerce_order_qa.orders WHERE id = ${Number(reservedOrderB.id)};`,
          );
          const invB = queryQaMysqlRows(
            `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
          );
          return (
            ob[0]?.[0] === 'SENT' &&
            ordB[0]?.[0] === 'CONFIRMED' &&
            ordB[0]?.[1] === 'COMPLETED' &&
            ordB[0]?.[2] === 'CONFIRMED' &&
            invB[0]?.[0] === '9' &&
            invB[0]?.[1] === '0'
          );
        },
        { timeoutMs: 35_000, intervalMs: 500, label: `Outbox automatic recovery for Order #${reservedOrderB.id}` },
      );

      // Verify Order A remained PENDING/PENDING (not buffered in an outbox) until explicit idempotent retry.
      const orderABeforeRetry = queryQaMysqlRows(
        `SELECT order_status, inventory_status FROM ecommerce_order_qa.orders WHERE id = ${orderAId};`,
      );
      expect(orderABeforeRetry[0]).toEqual(['PENDING', 'PENDING']);

      // Replay Order A idempotently: returns existing orderId, clears failure_reason, and reserves cleanly once.
      const retryOrderARes = await request.post(`${BASE_URL}/api/orders`, {
        headers: {
          authorization: `Bearer ${customerA.token}`,
          'Idempotency-Key': orderAKey,
        },
        data: {
          shippingAddress: 'Nikola Tesla, 300 Broker Way, Seattle, WA 98101, US (+15550101234)',
          items: [{ productId: prod.id, quantity: 1 }],
        },
      });
      expect([200, 201]).toContain(retryOrderARes.status());
      const retriedA = (await retryOrderARes.json()).data;
      expect(retriedA.id).toBe(orderAId);

      await waitForCondition(
        async () => {
          const ordA = queryQaMysqlRows(
            `SELECT inventory_status, failure_reason FROM ecommerce_order_qa.orders WHERE id = ${orderAId};`,
          );
          const invA = queryQaMysqlRows(
            `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
          );
          return ordA[0]?.[0] === 'RESERVED' && ordA[0]?.[1] === 'NULL' && invA[0]?.[0] === '8' && invA[0]?.[1] === '1';
        },
        { timeoutMs: 25_000, intervalMs: 400, label: `Order #${orderAId} post-retry reservation` },
      );
      const orderCountA = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_order_qa.orders WHERE customer_id = ${Number(customerA.userId)};`,
      );
      expect(Number(orderCountA[0][0])).toBe(1);
    });
  });

  test('Gateway downstream outage translates cleanly without stack leakage and restores SPA Catalog view on restart', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const baselineRes = await request.get(`${BASE_URL}/api/products?page=0&size=6`);
    expect(baselineRes.status()).toBe(200);
    expect(baselineRes.headers()['x-request-id']).toBeTruthy();

    await withQaOutage('catalog', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=catalog');

      const downRes = await request.get(`${BASE_URL}/api/products?page=0&size=6`);
      expect(downRes.status()).toBe(503);
      expect(downRes.headers()['x-request-id']).toBeTruthy();
      const rawBody = await downRes.text();
      const parsed = JSON.parse(rawBody);
      expect(parsed.success).toBe(false);
      expect(parsed.errorCode).toBe('SERVICE_UNAVAILABLE');
      expect(rawBody).not.toMatch(/8082|ConnectException|Exception/i);

      await page.goto('/catalog');
      await expect(page.getByText('Catalog temporarily unavailable')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Try Again' })).toBeVisible();

      const startOut = restart();
      expect(startOut).toContain('target=catalog');

      await page.getByRole('button', { name: 'Try Again' }).click();
      await expect(page.locator('article.product-card').first()).toBeVisible();
    });

    expect(pageErrors).toEqual([]);
  });

  test('Isolated MySQL 3307 shutdown stops requests at the session check with 503 and preserves all data upon restart', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const admin = await registerAndPromoteAdmin(request, 'rec-db-adm');
    const customer = await registerCustomerViaApi(request, 'rec-db-cust');
    const unitPrice = 70;
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Recovery DB Persistence Item ${uniqueTag('d')}`,
      sku: uniqueTag('RDBS').toUpperCase(),
      price: unitPrice,
      initialStock: 6,
    });
    const { order, payment } = await createAndPayOrderViaApi(request, customer.token, prod.id, 1);
    const expectedTotals = calculateOrderTotalsCents(unitPrice * 100, 1);

    // Wait for asynchronous Kafka notification pipeline to finish before capturing deterministic DB baseline.
    await waitForCondition(
      async () => {
        const rows = queryQaMysqlRows(
          `SELECT type FROM ecommerce_notification_qa.notifications WHERE customer_id = ${Number(customer.userId)} AND order_id = ${Number(order.id)};`,
        );
        const types = new Set(rows.map((r) => r[0]));
        return types.has('ORDER_CREATED') && types.has('PAYMENT_SUCCESS') && types.has('ORDER_CONFIRMED');
      },
      { timeoutMs: 25_000, intervalMs: 400, label: `Notification convergence before DB shutdown test` },
    );

    await signInViaUi(page, customer.email, customer.password);
    await page.goto('/account/orders');
    await expect(page.getByText(order.orderNumber)).toBeVisible();

    const preSnapshot = queryQaMysqlRows(
      `SELECT
         (SELECT COUNT(*) FROM ecommerce_order_qa.orders),
         (SELECT COALESCE(SUM(ROUND(final_amount * 100)), 0) FROM ecommerce_order_qa.orders),
         (SELECT COUNT(*) FROM ecommerce_payment_qa.payments),
         (SELECT COALESCE(SUM(ROUND(amount * 100)), 0) FROM ecommerce_payment_qa.payments),
         (SELECT COUNT(*) FROM ecommerce_notification_qa.notifications WHERE customer_id = ${Number(customer.userId)}),
         (SELECT available_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)})`,
    )[0];

    await withQaOutage('mysql', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=mysql');
      expect(stopOut).toContain('status=STOPPED_GRACEFUL');

      // Unavailable session state stops the request before the order service. Keep the UI session for retry.
      const orderDuringOutage = await request.post(`${BASE_URL}/api/orders`, {
        headers: {
          authorization: `Bearer ${customer.token}`,
          'Idempotency-Key': uniqueTag('db-down-ord'),
        },
        data: {
          shippingAddress: 'Alan Turing, 400 Hikari Blvd, Seattle, WA 98101, US (+15550101234)',
          items: [{ productId: prod.id, quantity: 1 }],
        },
      });
      expect(orderDuringOutage.status()).toBe(503);
      const errJson = await orderDuringOutage.json();
      expect(errJson.success).toBe(false);
      expect(errJson.errorCode).toBe('SERVICE_UNAVAILABLE');
      expect(JSON.stringify(errJson)).not.toMatch(/3307|jdbc|mysql|password/i);

      await page.reload();
      await expect(page.getByText('Unable to load orders')).toBeVisible();
      const ordersRetryBtn = page.locator('main').getByRole('button', { name: 'Retry' });
      await expect(ordersRetryBtn).toBeVisible();

      // Restart QA MySQL 3307 on preserved mysql-data without restarting Spring Boot JVMs.
      const startOut = restart();
      expect(startOut).toContain('target=mysql');

      // HikariCP pools reconnect automatically against restored MySQL 3307.
      await waitForCondition(
        async () => {
          const r = await request.get(`${BASE_URL}/api/orders/${order.id}`, {
            headers: { authorization: `Bearer ${customer.token}` },
          });
          return r.status() === 200;
        },
        { timeoutMs: 25_000, intervalMs: 500, label: 'HikariCP auto-reconnection to QA MySQL 3307' },
      );

      await ordersRetryBtn.click();
      await expect(page.getByText(order.orderNumber)).toBeVisible();

      const payRead = await request.get(`${BASE_URL}/api/payments/${payment.id}`, {
        headers: { authorization: `Bearer ${customer.token}` },
      });
      expect(payRead.status()).toBe(200);
      const payBody = (await payRead.json()).data;
      expect(payBody.status).toBe('COMPLETED');
      expect(Math.round(payBody.amount * 100)).toBe(expectedTotals.finalCents);

      const postSnapshot = queryQaMysqlRows(
        `SELECT
           (SELECT COUNT(*) FROM ecommerce_order_qa.orders),
           (SELECT COALESCE(SUM(ROUND(final_amount * 100)), 0) FROM ecommerce_order_qa.orders),
           (SELECT COUNT(*) FROM ecommerce_payment_qa.payments),
           (SELECT COALESCE(SUM(ROUND(amount * 100)), 0) FROM ecommerce_payment_qa.payments),
           (SELECT COUNT(*) FROM ecommerce_notification_qa.notifications WHERE customer_id = ${Number(customer.userId)}),
           (SELECT available_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)})`,
      )[0];
      expect(postSnapshot).toEqual(preSnapshot);
    });

    expect(pageErrors).toEqual([]);
  });
});
