import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  createAndPayOrderViaApi,
  createProductWithStockViaAdminApi,
  createReservedOrderViaApi,
  queryQaMysqlRows,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  signInViaUi,
  uniqueTag,
  waitForCondition,
} from '../helpers/qa-env.mjs';

function assertNoSensitiveLeak(rawText) {
  expect(rawText).not.toMatch(/Exception|at com\.ecommerce\.|jdbc:mysql|MYSQL_PWD|BEGIN PRIVATE KEY|3307|808[1-6]/i);
}

test.describe.serial('Write Authorization, Cross-Customer IDOR, XSS & Input Validation', () => {
  test('CUSTOMER cannot perform admin mutations or cross-customer writes; rejected writes create zero side effects', async ({
    request,
  }) => {
    const admin = await registerAndPromoteAdmin(request, 'sec-authz-adm');
    const custA = await registerCustomerViaApi(request, 'sec-authz-a');
    const custB = await registerCustomerViaApi(request, 'sec-authz-b');

    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `AuthZ Guard Item ${uniqueTag('a')}`,
      sku: uniqueTag('SAZ').toUpperCase(),
      price: 60,
      initialStock: 10,
    });
    const catList = (await (await request.get(`${BASE_URL}/api/categories`)).json()).data;
    const categoryId = catList[0].id;

    // Customer B creates an unpaid reserved order and a paid order (with notifications); Customer A creates own order for sim-override check
    const custBReserved = await createReservedOrderViaApi(request, custB.token, prod.id, 1);
    const { order: custBPaid, payment: custBPayment } = await createAndPayOrderViaApi(request, custB.token, prod.id, 1);
    const custAOwnOrder = await createReservedOrderViaApi(request, custA.token, prod.id, 1);

    const custBNotifId = await waitForCondition(
      async () => {
        const res = await request.get(`${BASE_URL}/api/notifications`, {
          headers: { authorization: `Bearer ${custB.token}` },
        });
        if (res.status() !== 200) return null;
        const first = (await res.json())?.data?.content?.[0];
        return first?.id ?? null;
      },
      { timeoutMs: 20_000, intervalMs: 300, label: `Customer B #${custB.userId} notification persistence` },
    );
    const invBaseline = queryQaMysqlRows(
      `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
    )[0];
    const resvBaseline = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_inventory_qa.inventory_reservations WHERE product_id = ${Number(prod.id)};`,
    )[0];
    const catBaseline = queryQaMysqlRows(
      `SELECT name, status FROM ecommerce_catalog_qa.categories WHERE id = ${Number(categoryId)};`,
    )[0];

    // 1. CUSTOMER write RBAC checks across Product, Category, Inventory, Order, Payment, Notification
    const custAHdrs = { authorization: `Bearer ${custA.token}` };
    const forbiddenChecks = [
      await request.post(`${BASE_URL}/api/products`, {
        headers: custAHdrs,
        data: { sku: 'HACK-001', name: 'Hacked', categoryId, price: 10 },
      }),
      await request.put(`${BASE_URL}/api/products/${prod.id}`, {
        headers: custAHdrs,
        data: { name: 'Hacked Price', price: 1 },
      }),
      await request.delete(`${BASE_URL}/api/products/${prod.id}`, { headers: custAHdrs }),
      await request.post(`${BASE_URL}/api/categories`, { headers: custAHdrs, data: { name: 'HackCat' } }),
      await request.put(`${BASE_URL}/api/categories/${categoryId}`, { headers: custAHdrs, data: { name: 'HackCat' } }),
      await request.delete(`${BASE_URL}/api/categories/${categoryId}`, { headers: custAHdrs }),
      await request.post(`${BASE_URL}/api/inventory`, {
        headers: custAHdrs,
        data: { productId: 99999, sku: 'X', availableQuantity: 5 },
      }),
      await request.put(`${BASE_URL}/api/inventory/${prod.id}`, {
        headers: custAHdrs,
        data: { availableQuantity: 999 },
      }),
      await request.post(`${BASE_URL}/api/inventory/${prod.id}/add-stock`, {
        headers: custAHdrs,
        data: { quantity: 50 },
      }),
      await request.post(`${BASE_URL}/api/inventory/reserve`, {
        headers: custAHdrs,
        data: { productId: prod.id, quantity: 1, orderId: 999 },
      }),
      await request.put(`${BASE_URL}/api/orders/${custBPaid.id}/status`, {
        headers: custAHdrs,
        data: { orderStatus: 'PROCESSING' },
      }),
      await request.post(`${BASE_URL}/api/payments/${custBPayment.id}/refund`, {
        headers: custAHdrs,
        data: { amount: 10, reason: 'Self refund attempt' },
      }),
      await request.get(`${BASE_URL}/api/payments/${custBPayment.id}/refunds/lookup?idempotencyKey=test`, {
        headers: custAHdrs,
      }),
      await request.get(`${BASE_URL}/api/notifications/admin`, { headers: custAHdrs }),
      await request.post(`${BASE_URL}/api/notifications/${custBNotifId}/retry`, { headers: custAHdrs }),
    ];
    for (const r of forbiddenChecks) {
      expect(r.status()).toBe(403);
    }

    // Customer cannot pass ADMIN-only simulatedOutcome override on their own payment
    const simOverrideAttempt = await request.post(`${BASE_URL}/api/payments`, {
      headers: { ...custAHdrs, 'Idempotency-Key': uniqueTag('sim-deny') },
      data: { orderId: custAOwnOrder.id, paymentMethod: 'CARD', simulatedOutcome: 'FAIL' },
    });
    expect(simOverrideAttempt.status()).toBe(403);

    // 2. Profile mass-assignment protection & Cross-Customer IDOR write checks
    const profileMassAssign = await request.put(`${BASE_URL}/api/users/me`, {
      headers: custAHdrs,
      data: {
        firstName: 'SafeName',
        role: 'ADMIN',
        status: 'INACTIVE',
        id: custB.userId,
      },
    });
    expect(profileMassAssign.status()).toBe(200);
    const profBody = (await profileMassAssign.json()).data;
    expect(profBody.id).toBe(custA.userId);
    expect(profBody.role).toBe('CUSTOMER');
    expect(profBody.status).toBe('ACTIVE');

    expect((await request.get(`${BASE_URL}/api/users/${custB.userId}`, { headers: custAHdrs })).status()).toBe(403);
    expect(
      (
        await request.put(`${BASE_URL}/api/users/${custB.userId}`, {
          headers: custAHdrs,
          data: { firstName: 'Hijacked' },
        })
      ).status(),
    ).toBe(403);

    expect(
      (await request.put(`${BASE_URL}/api/orders/${custBReserved.id}/cancel`, { headers: custAHdrs })).status(),
    ).toBe(403);
    expect(
      (
        await request.post(`${BASE_URL}/api/payments`, {
          headers: { ...custAHdrs, 'Idempotency-Key': uniqueTag('idor-pay') },
          data: { orderId: custBReserved.id, amount: custBReserved.finalAmount, paymentMethod: 'CARD' },
        })
      ).status(),
    ).toBe(403);
    expect((await request.get(`${BASE_URL}/api/payments/order/${custBPaid.id}`, { headers: custAHdrs })).status()).toBe(
      403,
    );
    expect(
      (await request.get(`${BASE_URL}/api/payments/${custBPayment.id}/refunds`, { headers: custAHdrs })).status(),
    ).toBe(403);
    expect(
      (await request.post(`${BASE_URL}/api/payments/${custBPayment.id}/retry-event`, { headers: custAHdrs })).status(),
    ).toBe(403);
    expect(
      (await request.patch(`${BASE_URL}/api/notifications/${custBNotifId}/read`, { headers: custAHdrs })).status(),
    ).toBe(403);

    // 3. Authoritative DB check: rejected product/category/inventory/order/payment/notification mutations created zero side effects
    const prodRow = queryQaMysqlRows(
      `SELECT name, ROUND(price * 100), status FROM ecommerce_catalog_qa.products WHERE id = ${Number(prod.id)};`,
    );
    expect(prodRow[0]).toEqual([prod.name, '6000', 'ACTIVE']);
    const catAfter = queryQaMysqlRows(
      `SELECT name, status FROM ecommerce_catalog_qa.categories WHERE id = ${Number(categoryId)};`,
    )[0];
    expect(catAfter).toEqual(catBaseline);
    const invAfter = queryQaMysqlRows(
      `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${Number(prod.id)};`,
    )[0];
    expect(invAfter).toEqual(invBaseline);
    const resvAfter = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_inventory_qa.inventory_reservations WHERE product_id = ${Number(prod.id)};`,
    )[0];
    expect(resvAfter).toEqual(resvBaseline);
    const ordBRow = queryQaMysqlRows(
      `SELECT order_status, payment_status FROM ecommerce_order_qa.orders WHERE id = ${Number(custBReserved.id)};`,
    );
    expect(ordBRow[0]).toEqual(['PENDING', 'PENDING']);
    const ordBPaidRow = queryQaMysqlRows(
      `SELECT order_status, payment_status FROM ecommerce_order_qa.orders WHERE id = ${Number(custBPaid.id)};`,
    );
    expect(ordBPaidRow[0]).toEqual(['CONFIRMED', 'COMPLETED']);
    const deniedProdRows = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_catalog_qa.products WHERE sku = 'HACK-001';`,
    );
    expect(Number(deniedProdRows[0][0])).toBe(0);
    const deniedCatRows = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_catalog_qa.categories WHERE name = 'HackCat';`,
    );
    expect(Number(deniedCatRows[0][0])).toBe(0);
    const deniedInvRows = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_inventory_qa.inventory WHERE product_id = 99999;`,
    );
    expect(Number(deniedInvRows[0][0])).toBe(0);
    const deniedResvRows = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_inventory_qa.inventory_reservations WHERE order_id = 999;`,
    );
    expect(Number(deniedResvRows[0][0])).toBe(0);
    const deniedPaysA = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_payment_qa.payments WHERE order_id = ${Number(custAOwnOrder.id)};`,
    );
    expect(Number(deniedPaysA[0][0])).toBe(0);
    const deniedPaysB = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_payment_qa.payments WHERE order_id = ${Number(custBReserved.id)};`,
    );
    expect(Number(deniedPaysB[0][0])).toBe(0);
    const refundCnt = queryQaMysqlRows(
      `SELECT COUNT(*) FROM ecommerce_payment_qa.payment_refunds WHERE payment_id = ${Number(custBPayment.id)};`,
    );
    expect(Number(refundCnt[0][0])).toBe(0);
    const notifRow = queryQaMysqlRows(
      `SELECT read_status FROM ecommerce_notification_qa.notifications WHERE id = ${Number(custBNotifId)};`,
    );
    expect(notifRow[0][0]).toBe('0');
  });

  test('SQL-like input, stored XSS strings, malformed JSON, invalid enums & session storage execute safely', async ({
    page,
    request,
  }) => {
    const admin = await registerAndPromoteAdmin(request, 'sec-xss-adm');
    const cust = await registerCustomerViaApi(request, 'sec-xss-cust');

    const xssPayload = '<img src=x onerror="window.__brevikXss=1">';
    const sqlLikeKeyword = "' OR 1=1 --";

    // Store benign XSS-like string in Product & Customer Profile
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Safe ${xssPayload}`,
      sku: uniqueTag('SXSS').toUpperCase(),
      price: 40,
      initialStock: 5,
    });
    const updProf = await request.put(`${BASE_URL}/api/users/me`, {
      headers: { authorization: `Bearer ${cust.token}` },
      data: { firstName: xssPayload },
    });
    expect(updProf.status()).toBe(200);

    // Parameterized search treats SQL-like payload cleanly without SQL error or dump
    const sqliRes = await request.get(`${BASE_URL}/api/products/search?keyword=${encodeURIComponent(sqlLikeKeyword)}`);
    expect(sqliRes.status()).toBe(200);
    expect((await sqliRes.json()).data.content).toEqual([]);

    // Malformed JSON & invalid enum rejected cleanly at 400 without leaking internals
    const malformedRes = await request.post(`${BASE_URL}/api/orders`, {
      headers: {
        authorization: `Bearer ${cust.token}`,
        'content-type': 'application/json',
      },
      data: '{"shippingAddress":',
    });
    expect(malformedRes.status()).toBe(400);
    const malformedText = await malformedRes.text();
    assertNoSensitiveLeak(malformedText);

    const invalidEnumRes = await request.put(`${BASE_URL}/api/orders/1/status`, {
      headers: {
        authorization: `Bearer ${admin.token}`,
        'content-type': 'application/json',
      },
      data: '{"orderStatus":"BOGUS_STATE"}',
    });
    expect(invalidEnumRes.status()).toBe(400);
    assertNoSensitiveLeak(await invalidEnumRes.text());

    // Browser verification: stored XSS payload renders literally on PDP & Profile with zero script execution
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await signInViaUi(page, cust.email, cust.password);
    await page.goto(`/products/${prod.id}`);
    await expect(page.getByRole('heading', { name: `Safe ${xssPayload}` })).toBeVisible();
    expect(await page.evaluate(() => window.__brevikXss ?? null)).toBeNull();

    await page.goto('/account/profile');
    await expect(page.getByLabel(/First name/i)).toHaveValue(xssPayload);

    const browserAudit = await page.evaluate(() => ({
      xssFlag: window.__brevikXss ?? null,
      localLen: window.localStorage.length,
      sessionKeys: Object.keys(window.sessionStorage),
      sessionSerialized: JSON.stringify(window.sessionStorage),
    }));
    expect(browserAudit.xssFlag).toBeNull();
    expect(browserAudit.localLen).toBe(0);
    expect(browserAudit.sessionSerialized).not.toContain(cust.password);
    expect(pageErrors).toEqual([]);
  });
});
