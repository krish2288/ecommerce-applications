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

test.describe.serial('Financial Input Integrity, Fulfillment Fences & Unavailable-Order Refund Safety', () => {
  test('Rejects client price/amount tampering, excess decimals, invalid currency, oversized quantities, over-refunds & post-fulfillment full refunds', async ({
    request,
  }) => {
    const admin = await registerAndPromoteAdmin(request, 'sec-fin-adm');
    const customer = await registerCustomerViaApi(request, 'sec-fin-cust');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Financial Guard Item ${uniqueTag('f')}`,
      sku: uniqueTag('SFIN').toUpperCase(),
      price: 2400,
      initialStock: 10,
    });
    const expectedTotals = calculateOrderTotalsCents(240000, 1); // ₹2,400.00 (incl. ₹366.10 GST) + ₹0.00 shipping = ₹2,400.00 (240000 paise)
    const custHdrs = { authorization: `Bearer ${customer.token}` };
    const admHdrs = { authorization: `Bearer ${admin.token}` };

    // 1. Server-side authoritative pricing ignores tampered client unitPrice / totalAmount / finalAmount
    const ordRes = await request.post(`${BASE_URL}/api/orders`, {
      headers: { ...custHdrs, 'Idempotency-Key': uniqueTag('fin-price') },
      data: {
        shippingAddress: 'Ada Lovelace, 100 Integrity Way, Seattle, WA 98101, US (+15550101234)',
        totalAmount: 0.01,
        taxAmount: 0.0,
        finalAmount: 0.01,
        items: [{ productId: prod.id, quantity: 1, unitPrice: 0.01 }],
      },
    });
    expect(ordRes.status()).toBe(201);
    const createdOrd = (await ordRes.json()).data;
    expect(Math.round(createdOrd.totalAmount * 100)).toBe(expectedTotals.subtotalCents);
    expect(Math.round(createdOrd.taxAmount * 100)).toBe(expectedTotals.taxCents);
    expect(Math.round(createdOrd.shippingAmount * 100)).toBe(expectedTotals.shippingCents);
    expect(Math.round(createdOrd.finalAmount * 100)).toBe(expectedTotals.finalCents);
    const persistedLine = queryQaMysqlRows(
      `SELECT ROUND(unit_price * 100), ROUND(subtotal * 100), quantity FROM ecommerce_order_qa.order_items WHERE order_id = ${Number(createdOrd.id)};`,
    );
    expect(persistedLine[0]).toEqual(['240000', '240000', '1']);

    await waitForCondition(
      async () => {
        const r = await request.get(`${BASE_URL}/api/orders/${createdOrd.id}`, { headers: custHdrs });
        return (await r.json())?.data?.inventoryStatus === 'RESERVED';
      },
      { timeoutMs: 25_000, intervalMs: 400, label: `Order #${createdOrd.id} RESERVED` },
    );

    // 2. Quantity <= 0 and > 1000 rejected cleanly on cart and orders
    expect(
      (await request.post(`${BASE_URL}/api/cart/items`, { headers: custHdrs, data: { productId: prod.id, quantity: 0 } }))
        .status(),
    ).toBe(400);
    expect(
      (
        await request.post(`${BASE_URL}/api/cart/items`, {
          headers: custHdrs,
          data: { productId: prod.id, quantity: 1001 },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.post(`${BASE_URL}/api/orders`, {
          headers: { ...custHdrs, 'Idempotency-Key': uniqueTag('fin-qty-max') },
          data: {
            shippingAddress: 'Ada Lovelace, 100 Integrity Way, Seattle, WA 98101, US (+15550101234)',
            items: [{ productId: prod.id, quantity: 1001 }],
          },
        })
      ).status(),
    ).toBe(400);

    // 3. Payment input tampering: zero, negative, 3-decimal, overflow, mismatch (₹0.01 off), unsupported currency (USD/EUR)
    const finalAmt = expectedTotals.finalCents / 100;
    for (const badPayload of [
      { orderId: createdOrd.id, amount: 0, paymentMethod: 'CARD' },
      { orderId: createdOrd.id, amount: -10.0, paymentMethod: 'CARD' },
      { orderId: createdOrd.id, amount: Number((finalAmt + 0.005).toFixed(3)), paymentMethod: 'CARD' },
      { orderId: createdOrd.id, amount: 999999999, paymentMethod: 'CARD' },
      { orderId: createdOrd.id, amount: Number(((expectedTotals.finalCents - 1) / 100).toFixed(2)), paymentMethod: 'CARD' },
      { orderId: createdOrd.id, amount: finalAmt, currency: 'USD', paymentMethod: 'CARD' },
      { orderId: createdOrd.id, amount: finalAmt, currency: 'EUR', paymentMethod: 'CARD' },
    ]) {
      const pRes = await request.post(`${BASE_URL}/api/payments`, {
        headers: { ...custHdrs, 'Idempotency-Key': uniqueTag('bad-pay') },
        data: badPayload,
      });
      expect(pRes.status()).toBe(400);
    }

    // Zero payments or transactions created by any rejected payment request
    const zeroPays = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_payment_qa.payments WHERE order_id = ${Number(createdOrd.id)};`,
    );
    expect(Number(zeroPays[0][0])).toBe(0);

    // 4. Payment attempt against CANCELLED order rejected at 409 ORDER_CANCELLED
    const cancelledOrd = await createReservedOrderViaApi(request, customer.token, prod.id, 1);
    const cancelRes = await request.put(`${BASE_URL}/api/orders/${cancelledOrd.id}/cancel`, { headers: custHdrs });
    expect(cancelRes.status()).toBe(200);
    const payCancelledRes = await request.post(`${BASE_URL}/api/payments`, {
      headers: { ...custHdrs, 'Idempotency-Key': uniqueTag('pay-canc') },
      data: { orderId: cancelledOrd.id, amount: cancelledOrd.finalAmount, paymentMethod: 'CARD' },
    });
    expect(payCancelledRes.status()).toBe(409);
    expect((await payCancelledRes.json())?.errorCode).toBe('ORDER_CANCELLED');

    // 5. Settle createdOrd, then verify negative/over-balance/precision/TIMEOUT refund rejections & post-fulfillment fence
    const settleRes = await request.post(`${BASE_URL}/api/payments`, {
      headers: { ...custHdrs, 'Idempotency-Key': uniqueTag('pay-ok') },
      data: { orderId: createdOrd.id, amount: createdOrd.finalAmount, paymentMethod: 'CARD' },
    });
    expect([201, 202]).toContain(settleRes.status());
    const settledPayment = (await settleRes.json()).data;

    await waitForCondition(
      async () => {
        const r = await request.get(`${BASE_URL}/api/orders/${createdOrd.id}`, { headers: custHdrs });
        return (await r.json())?.data?.orderStatus === 'CONFIRMED';
      },
      { timeoutMs: 25_000, intervalMs: 400, label: `Order #${createdOrd.id} CONFIRMED` },
    );

    for (const badRefund of [
      { expectedStatus: 400, data: { amount: 0, reason: 'Zero refund' } },
      { expectedStatus: 400, data: { amount: -5, reason: 'Negative refund' } },
      { expectedStatus: 400, data: { amount: 10.123, reason: 'Excess decimal precision' } },
      { expectedStatus: 400, data: { amount: 10.0, reason: 'Unsupported outcome', simulatedOutcome: 'TIMEOUT' } },
      { expectedStatus: 409, data: { amount: Number(((expectedTotals.finalCents + 1) / 100).toFixed(2)), reason: 'Exceeds settled balance' } },
    ]) {
      const rRes = await request.post(`${BASE_URL}/api/payments/${settledPayment.id}/refund`, {
        headers: { ...admHdrs, 'Idempotency-Key': uniqueTag('bad-rfnd') },
        data: badRefund.data,
      });
      expect(rRes.status()).toBe(badRefund.expectedStatus);
    }

    // Progress fulfillment to PROCESSING, then verify full refund is fenced while partial refund stays intact
    const shipStepRes = await request.put(`${BASE_URL}/api/orders/${createdOrd.id}/status`, {
      headers: admHdrs,
      data: { orderStatus: 'PROCESSING' },
    });
    expect(shipStepRes.status()).toBe(200);

    const blockedFullRefund = await request.post(`${BASE_URL}/api/payments/${settledPayment.id}/refund`, {
      headers: { ...admHdrs, 'Idempotency-Key': uniqueTag('full-fenced') },
      data: { reason: 'Post-fulfillment full refund attempt' },
    });
    expect(blockedFullRefund.status()).toBe(409);
    expect((await blockedFullRefund.json())?.errorCode).toBe('FULFILLMENT_BLOCKS_FULL_REFUND');

    const partialOk = await request.post(`${BASE_URL}/api/payments/${settledPayment.id}/refund`, {
      headers: { ...admHdrs, 'Idempotency-Key': uniqueTag('partial-ok') },
      data: { amount: 200.0, reason: 'Legitimate post-fulfillment partial adjustment' },
    });
    expect(partialOk.status()).toBe(201);

    const payDb = queryQaMysqlRows(
      `SELECT status, ROUND(amount * 100), ROUND(refunded_amount * 100), ROUND((amount - refunded_amount) * 100)
       FROM ecommerce_payment_qa.payments WHERE id = ${Number(settledPayment.id)};`,
    );
    expect(payDb[0]).toEqual([
      'PARTIALLY_REFUNDED',
      String(expectedTotals.finalCents),
      '20000',
      String(expectedTotals.finalCents - 20_000),
    ]);
    const rfndDbCount = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_refunds WHERE payment_id = ${Number(settledPayment.id)};`,
    );
    expect(Number(rfndDbCount[0][0])).toBe(1);
  });

  test('Section 9: Unavailable order verification in /admin/payments/:id fails closed at 503 ORDER_SERVICE_UNAVAILABLE for partial and full refunds without ledger side effects', async ({
    page,
    request,
  }) => {
    const admin = await registerAndPromoteAdmin(request, 'sec-orddown-adm');
    const customer = await registerCustomerViaApi(request, 'sec-orddown-cust');
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Order Unavail Refund Guard ${uniqueTag('v')}`,
      sku: uniqueTag('SOV').toUpperCase(),
      price: 1500,
      initialStock: 5,
    });
    const { order, payment } = await createAndPayOrderViaApi(request, customer.token, prod.id, 1);

    await signInViaUi(page, admin.email, admin.password);
    await page.goto(`/admin/payments/${payment.id}`);
    await expect(page.getByText(order.orderNumber)).toBeVisible();

    let refundPostCount = 0;
    page.on('request', (req) => {
      if (req.url().includes(`/api/payments/${payment.id}/refund`) && req.method() === 'POST') {
        refundPostCount += 1;
      }
    });

    await withQaOutage('order', async ({ stopOut, restart }) => {
      expect(stopOut).toContain('target=order');

      // Reload detail page with Order Service down: UI renders "Order Verification Incomplete"
      await page.reload();
      await expect(page.getByText('Order Verification Incomplete')).toBeVisible();
      const partialBtn = page.getByRole('button', { name: 'Partial Refund' });
      const fullBtn = page.getByRole('button', { name: 'Refund Remaining Balance' });
      await expect(partialBtn).toBeEnabled();
      await expect(fullBtn).toBeEnabled();

      // Attempt partial refund via UI drawer -> backend rejects cleanly at 503 ORDER_SERVICE_UNAVAILABLE
      await partialBtn.click();
      await page.getByLabel(/Refund Amount/i).fill('20.00');
      await page.getByLabel(/Refund Reason/i).fill('Refund attempt during order outage');
      await page.getByRole('button', { name: 'Review Refund' }).click();

      const confirmDlg = page.getByRole('alertdialog');
      await expect(confirmDlg).toBeVisible();
      const [refundResp] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().includes(`/api/payments/${payment.id}/refund`) && r.request().method() === 'POST',
        ),
        confirmDlg.getByRole('button', { name: 'Issue Refund' }).click(),
      ]);
      expect(refundResp.status()).toBe(503);
      expect((await refundResp.json())?.errorCode).toBe('ORDER_SERVICE_UNAVAILABLE');

      // UI retains conservative recovery banner and never auto-replays
      await expect(page.getByText('Refund Outcome Requires Verification')).toBeVisible();

      // Direct full refund API call also fails closed at 503 ORDER_SERVICE_UNAVAILABLE
      const fullApiAttempt = await request.post(`${BASE_URL}/api/payments/${payment.id}/refund`, {
        headers: {
          authorization: `Bearer ${admin.token}`,
          'Idempotency-Key': uniqueTag('orddown-full'),
        },
        data: { reason: 'Full refund attempt during order outage' },
      });
      expect(fullApiAttempt.status()).toBe(503);
      expect((await fullApiAttempt.json())?.errorCode).toBe('ORDER_SERVICE_UNAVAILABLE');

      // Verify zero refund or ledger entries persisted
      const rfndCount = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_refunds WHERE payment_id = ${Number(payment.id)};`,
      );
      expect(Number(rfndCount[0][0])).toBe(0);
      const txCount = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_transactions WHERE payment_id = ${Number(payment.id)};`,
      );
      expect(Number(txCount[0][0])).toBe(1);
      const payState = queryQaMysqlRows(
        `SELECT status, ROUND(refunded_amount * 100), ROUND((amount - refunded_amount) * 100)
         FROM ecommerce_payment_qa.payments WHERE id = ${Number(payment.id)};`,
      );
      expect(payState[0]).toEqual(['COMPLETED', '0', '159900']);

      // Restart Order Service and verify Admin UI reconciliation clears cleanly with intact balance
      const startOut = restart();
      expect(startOut).toContain('target=order');
      await waitForCondition(
        async () => {
          const r = await request.get(`${BASE_URL}/api/orders/${order.id}`, {
            headers: { authorization: `Bearer ${admin.token}` },
          });
          return r.status() === 200;
        },
        { timeoutMs: 30_000, intervalMs: 500, label: `Order #${order.id} restored` },
      );

      await page.getByRole('button', { name: 'Verify Refund Status' }).click();
      await expect(page.getByText(order.orderNumber)).toBeVisible();
      await expect(page.getByText('Order Verification Incomplete')).toHaveCount(0);
      await expect(page.getByText('Refund Outcome Requires Verification')).toBeVisible();
      await expect(page.getByText(/Exact operation lookup found no persisted record yet for key/i).first()).toBeVisible();
      expect(refundPostCount).toBe(1);

      const postReconcileRfnd = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_refunds WHERE payment_id = ${Number(payment.id)};`,
      );
      expect(Number(postReconcileRfnd[0][0])).toBe(0);
      const postReconcileTx = queryQaMysqlRows(
        `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_transactions WHERE payment_id = ${Number(payment.id)};`,
      );
      expect(Number(postReconcileTx[0][0])).toBe(1);
      const postReconcilePay = queryQaMysqlRows(
        `SELECT status, ROUND(refunded_amount * 100), ROUND((amount - refunded_amount) * 100)
         FROM ecommerce_payment_qa.payments WHERE id = ${Number(payment.id)};`,
      );
      expect(postReconcilePay[0]).toEqual(['COMPLETED', '0', '159900']);
    });
  });
});
