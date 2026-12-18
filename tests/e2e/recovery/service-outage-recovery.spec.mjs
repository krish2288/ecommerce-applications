import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  calculateOrderTotalsCents,
  createAndPayOrderViaApi,
  createProductWithStockViaAdminApi,
  createReservedOrderViaApi,
  formatInr,
  queryQaMysqlRows,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  signInViaUi,
  uniqueTag,
  waitForCondition,
  withQaOutage,
} from '../helpers/qa-env.mjs';

test.describe.serial('Microservice Outages & Restart Recovery (Inventory, Payment, Notification)', () => {
  test('Inventory outage degrades PDP & blocks checkout safely, then recovers after restart without lost stock', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const admin = await registerAndPromoteAdmin(request, 'rec-inv-adm');
    const customer = await registerCustomerViaApi(request, 'rec-inv-cust');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Recovery Inventory Item ${uniqueTag('i')}`,
      sku: uniqueTag('RINV').toUpperCase(),
      price: 45,
      initialStock: 8,
    });

    await signInViaUi(page, customer.email, customer.password);
    await page.goto(`/products/${prod.id}`);
    await expect(page.getByText('8 in stock')).toBeVisible();

    const addToBagBtn = page.getByRole('button', { name: `Add ${prod.name} to shopping bag` });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/cart') && r.request().method() === 'POST' && r.status() < 300),
      addToBagBtn.click(),
    ]);

    await withQaOutage('inventory', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=inventory');

      // Gateway returns explicit 503 SERVICE_UNAVAILABLE while Inventory is offline.
      const invProbe = await request.get(`${BASE_URL}/api/inventory/${prod.id}`);
      expect(invProbe.status()).toBe(503);
      expect((await invProbe.json())?.errorCode).toBe('SERVICE_UNAVAILABLE');

      // PDP renders explicit availability-unconfirmed/unavailable state rather than fake Out of Stock or In Stock.
      await page.goto(`/products/${prod.id}`);
      await expect(page.getByText('Stock Check Unavailable')).toBeVisible();
      await expect(page.getByText('Unable to confirm stock right now')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry Stock Check' })).toBeVisible();
      await expect(addToBagBtn).toBeDisabled();

      // Order placement fails closed at 503 with zero persisted order or stock deduction.
      const orderAttempt = await request.post(`${BASE_URL}/api/orders`, {
        headers: {
          authorization: `Bearer ${customer.token}`,
          'Idempotency-Key': uniqueTag('inv-down-ord'),
        },
        data: {
          shippingAddress: 'Grace Hopper, 200 Failover Ln, Seattle, WA 98101, US (+15550101234)',
          items: [{ productId: prod.id, quantity: 1 }],
        },
      });
      expect(orderAttempt.status()).toBe(503);
      expect((await orderAttempt.json())?.errorCode).toBe('INVENTORY_SERVICE_UNAVAILABLE');

      const invDuring = queryQaMysqlRows(
        `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
      );
      expect(invDuring[0]).toEqual(['8', '0']);
      const ordersDuring = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_order_qa.orders WHERE customer_id = ${Number(customer.userId)};`,
      );
      expect(Number(ordersDuring[0][0])).toBe(0);
      const paymentsDuring = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payments WHERE customer_id = ${Number(customer.userId)};`,
      );
      expect(Number(paymentsDuring[0][0])).toBe(0);

      // Restart Inventory Service on preserved DB (no schema reset).
      const startOut = restart();
      expect(startOut).toContain('target=inventory');

      // Supported user recovery: Retry Stock Check on PDP restores live stock; retry order creation reserves cleanly.
      await page.getByRole('button', { name: 'Retry Stock Check' }).click();
      await expect(page.getByText('8 in stock')).toBeVisible();
      await expect(addToBagBtn).toBeEnabled();

      const reservedOrder = await createReservedOrderViaApi(request, customer.token, prod.id, 1, { timeoutMs: 60_000 });
      expect(reservedOrder.inventoryStatus).toBe('RESERVED');

      const invAfter = queryQaMysqlRows(
        `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
      );
      expect(invAfter[0]).toEqual(['7', '1']);
    });

    expect(pageErrors).toEqual([]);
  });

  test('Payment outage preserves unresolved protection, prevents double charge, and resumes single settlement cleanly', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const admin = await registerAndPromoteAdmin(request, 'rec-pay-adm');
    const customer = await registerCustomerViaApi(request, 'rec-pay-cust');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Recovery Payment Item ${uniqueTag('p')}`,
      sku: uniqueTag('RPAY').toUpperCase(),
      price: 1299,
      initialStock: 5,
    });

    const totals = calculateOrderTotalsCents(129900, 1); // ₹1,299.00 (incl. GST) + ₹99.00 shipping = ₹1,398.00
    const reservedOrder = await createReservedOrderViaApi(request, customer.token, prod.id, 1);

    await signInViaUi(page, customer.email, customer.password);
    await page.goto(`/checkout/order/${reservedOrder.id}`);
    const confirmDetailsBtn = page.getByRole('button', { name: 'Confirm Order Details' });
    await expect(confirmDetailsBtn).toBeVisible();
    await confirmDetailsBtn.click();

    const continueBtn = page.getByRole('button', { name: /Continue to Payment/i });
    await expect(continueBtn).toBeEnabled();
    await Promise.all([
      page.waitForURL(new RegExp(`/checkout/payment/${reservedOrder.id}$`)),
      continueBtn.click(),
    ]);
    const cardRadio = page.locator('#brevik-pay-method-CARD');
    if (!(await cardRadio.isChecked())) {
      await cardRadio.check({ force: true });
    }
    const payButton = page.getByRole('button', { name: new RegExp(`Pay ${formatInr(totals.finalCents).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i') });
    await expect(payButton).toBeEnabled();

    await withQaOutage('payment', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=payment');

      const [lookupFailResp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes(`/api/payments/order/${reservedOrder.id}`) && r.request().method() === 'GET'),
        payButton.click(),
      ]);
      expect(lookupFailResp.status()).toBe(503);
      expect((await lookupFailResp.json())?.errorCode).toBe('SERVICE_UNAVAILABLE');

      // UI transitions safely to unavailable eligibility state without false confirmation or charge submission.
      expect(page.url()).toContain(`/checkout/payment/${reservedOrder.id}`);
      await expect(page.getByRole('button', { name: 'Refresh Order & Payment Status' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Payment action unavailable' })).toBeDisabled();
      await expect(page.getByText('Payment Settled')).toHaveCount(0);

      // DB state during outage remains clean: order unpaid/unclaimed, 0 payments, stock still reserved once.
      const ordDuring = queryQaMysqlRows(
        `SELECT order_status, payment_status, inventory_status, payment_claim_status FROM ecommerce_order_qa.orders WHERE id = ${Number(reservedOrder.id)};`,
      );
      expect(ordDuring[0]).toEqual(['PENDING', 'PENDING', 'RESERVED', 'NONE']);
      const payCountDuring = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payments WHERE order_id = ${Number(reservedOrder.id)};`,
      );
      expect(Number(payCountDuring[0][0])).toBe(0);

      // Page reload during outage keeps safe unavailable protection active.
      await page.reload();
      await expect(page.getByRole('button', { name: 'Refresh Order & Payment Status' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Payment action unavailable' })).toBeDisabled();

      // Restart Payment Service on preserved DB.
      const startOut = restart();
      expect(startOut).toContain('target=payment');

      // Supported recovery: refresh status verifies order is eligible, re-enables Pay, and settles once.
      await page.getByRole('button', { name: 'Refresh Order & Payment Status' }).click();
      await expect(payButton).toBeEnabled();

      await Promise.all([
        page.waitForURL(new RegExp(`/orders/${reservedOrder.id}/confirmation`)),
        payButton.click(),
      ]);
      await expect(page.getByText(formatInr(totals.finalCents)).first()).toBeVisible();

      // Authoritative DB check after recovery: single COMPLETED payment & CHARGE transaction + deducted stock.
      await waitForCondition(
        async () => {
          const ordAfter = queryQaMysqlRows(
            `SELECT order_status, payment_status, inventory_status FROM ecommerce_order_qa.orders WHERE id = ${Number(reservedOrder.id)};`,
          );
          const invAfter = queryQaMysqlRows(
            `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
          );
          return (
            ordAfter[0]?.[0] === 'CONFIRMED' &&
            ordAfter[0]?.[1] === 'COMPLETED' &&
            ordAfter[0]?.[2] === 'CONFIRMED' &&
            invAfter[0]?.[0] === '4' &&
            invAfter[0]?.[1] === '0'
          );
        },
        { timeoutMs: 25_000, intervalMs: 400, label: `Order #${reservedOrder.id} post-payment settlement` },
      );

      const payRows = queryQaMysqlRows(
        `SELECT status, ROUND(amount * 100) FROM ecommerce_payment_qa.payments WHERE order_id = ${Number(reservedOrder.id)};`,
      );
      expect(payRows).toHaveLength(1);
      expect(payRows[0]).toEqual(['COMPLETED', String(totals.finalCents)]);

      const txRows = queryQaMysqlRows(
        `SELECT pt.transaction_type, pt.status, pt.idempotency_key FROM ecommerce_payment_qa.payment_transactions pt JOIN ecommerce_payment_qa.payments p ON pt.payment_id = p.id WHERE p.order_id = ${Number(reservedOrder.id)};`,
      );
      expect(txRows).toHaveLength(1);
      expect(txRows[0]?.[0]).toBe('CHARGE');
      expect(txRows[0]?.[1]).toBe('SUCCEEDED');
      const recordedKey = txRows[0][2];

      // Replay with identical Idempotency-Key returns 200 idempotently with zero duplicate charge.
      const replayRes = await request.post(`${BASE_URL}/api/payments`, {
        headers: {
          authorization: `Bearer ${customer.token}`,
          'Idempotency-Key': recordedKey,
        },
        data: {
          orderId: reservedOrder.id,
          amount: reservedOrder.finalAmount,
          currency: 'INR',
          paymentMethod: 'CARD',
        },
      });
      expect(replayRes.status()).toBe(200);
      const txCountAfterReplay = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_transactions pt JOIN ecommerce_payment_qa.payments p ON pt.payment_id = p.id WHERE p.order_id = ${Number(reservedOrder.id)};`,
      );
      expect(Number(txCountAfterReplay[0][0])).toBe(1);
    });

    expect(pageErrors).toEqual([]);
  });

  test('Notification outage leaves financial settlement authoritative and recovers queued Kafka events automatically on restart', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const admin = await registerAndPromoteAdmin(request, 'rec-not-adm');
    const customer = await registerCustomerViaApi(request, 'rec-not-cust');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Recovery Notification Item ${uniqueTag('n')}`,
      sku: uniqueTag('RNOT').toUpperCase(),
      price: 55,
      initialStock: 5,
    });

    await signInViaUi(page, customer.email, customer.password);

    await withQaOutage('notification', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=notification');

      // Purchase completes end-to-end while Notification Service is offline.
      const { order, payment } = await createAndPayOrderViaApi(request, customer.token, prod.id, 1);
      expect(order.orderStatus).toBe('CONFIRMED');
      expect(payment.status).toBe('COMPLETED');

      const notifProbe = await request.get(`${BASE_URL}/api/notifications`, {
        headers: { authorization: `Bearer ${customer.token}` },
      });
      expect(notifProbe.status()).toBe(503);
      expect((await notifProbe.json())?.errorCode).toBe('SERVICE_UNAVAILABLE');

      // Zero false notifications stored while consumer is stopped.
      const notifDuring = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_notification_qa.notifications WHERE customer_id = ${Number(customer.userId)};`,
      );
      expect(Number(notifDuring[0][0])).toBe(0);

      // Customer Notifications page degrades safely without showing zero-unread false confirmation.
      await page.goto('/account/notifications');
      await expect(page.getByText('Unable to load notifications')).toBeVisible();
      await expect(page.locator('main').getByRole('button', { name: 'Retry' })).toBeVisible();

      // Restart Notification Service on preserved DB & Kafka consumer offsets.
      const startOut = restart();
      expect(startOut).toContain('target=notification');

      // Consumer automatically replays unacknowledged Kafka topics into persisted notifications.
      const recoveredTypes = await waitForCondition(
        async () => {
          const rows = queryQaMysqlRows(
            `SELECT type, delivery_status, simulated FROM ecommerce_notification_qa.notifications WHERE customer_id = ${Number(customer.userId)} AND order_id = ${Number(order.id)};`,
          );
          const types = new Set(rows.filter((r) => r[1] === 'SENT' && r[2] === '1').map((r) => r[0]));
          if (types.has('ORDER_CREATED') && types.has('PAYMENT_SUCCESS') && types.has('ORDER_CONFIRMED')) {
            return Array.from(types).sort();
          }
          return null;
        },
        { timeoutMs: 60_000, intervalMs: 500, label: `Customer #${customer.userId} Kafka backlog notifications` },
      );
      expect(recoveredTypes).toEqual(['ORDER_CONFIRMED', 'ORDER_CREATED', 'PAYMENT_SUCCESS']);

      await page.locator('main').getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByText(new RegExp(order.orderNumber)).first()).toBeVisible();
    });

    expect(pageErrors).toEqual([]);
  });
});
