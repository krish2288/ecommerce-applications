import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  createAndPayOrderViaApi,
  createProductWithStockViaAdminApi,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  signInViaUi,
  uniqueTag,
} from './helpers/qa-env.mjs';

test.describe('Authorization & Cross-Customer Ownership Boundaries', () => {
  test('redirects unauthenticated visitors away from protected customer and admin routes', async ({ page }) => {
    for (const protectedPath of ['/account/orders', '/checkout', '/admin/overview']) {
      await page.goto(protectedPath);
      await expect(page).toHaveURL(/\/auth\/login\?returnUrl=/);
    }
  });

  test('blocks CUSTOMER access to /admin and another customer orders/payments/confirmation while permitting valid ADMIN', async ({
    browser,
    request,
  }) => {
    const tag = uniqueTag('own');
    const admin = await registerAndPromoteAdmin(request, 'own-adm');
    const customerA = await registerCustomerViaApi(request, 'own-a');
    const customerB = await registerCustomerViaApi(request, 'own-b');

    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Ownership Item ${tag}`,
      sku: `E2E-OWN-${tag.slice(-6).toUpperCase()}`,
      price: 55,
      initialStock: 5,
    });
    const { order: orderB, payment: paymentB } = await createAndPayOrderViaApi(request, customerB.token, prod.id, 1);

    // 1. Customer A cannot navigate to /admin or access Customer B order/confirmation/payment
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    try {
      await signInViaUi(pageA, customerA.email, customerA.password);
      await pageA.waitForURL((url) => url.pathname === '/' || url.pathname === '/catalog');

      await pageA.goto('/admin/overview');
      await expect(pageA).toHaveURL(/\/forbidden$/);
      await expect(pageA.locator('main')).toContainText('Administrator access required');

      await pageA.goto(`/account/orders/${orderB.id}`);
      await expect(pageA.locator('main')).toContainText(/not found|restricted|permission/i);
      await expect(pageA.locator('main')).not.toContainText(orderB.orderNumber);

      await pageA.goto(`/orders/${orderB.id}/confirmation`);
      await expect(pageA.locator('main')).toContainText(/restricted|not found|not authorized/i);
      await expect(pageA.locator('main')).not.toContainText(orderB.orderNumber);

      await pageA.goto(`/account/payments/${paymentB.id}`);
      await expect(pageA.locator('main')).toContainText(/not found|restricted|permission/i);
      await expect(pageA.locator('main')).not.toContainText(paymentB.paymentReference);
    } finally {
      await ctxA.close();
    }

    // Backend Gateway API enforcement parity for cross-customer and customer->admin boundaries
    const custHdrs = { authorization: `Bearer ${customerA.token}` };
    const rOrder = await request.get(`${BASE_URL}/api/orders/${orderB.id}`, { headers: custHdrs });
    const rPayment = await request.get(`${BASE_URL}/api/payments/${paymentB.id}`, { headers: custHdrs });
    const rRefund = await request.post(`${BASE_URL}/api/payments/${paymentB.id}/refund`, {
      headers: { ...custHdrs, 'Idempotency-Key': uniqueTag('denied-ref') },
      data: { amount: 10, reason: 'Unauthorized probe' },
    });
    expect([403, 404]).toContain(rOrder.status());
    expect([403, 404]).toContain(rPayment.status());
    expect(rRefund.status()).toBe(403);

    // 2. Valid ADMIN succeeds into /admin/overview
    const ctxAdm = await browser.newContext();
    const pageAdm = await ctxAdm.newPage();
    try {
      await signInViaUi(pageAdm, admin.email, admin.password);
      await pageAdm.goto('/admin/overview');
      await expect(pageAdm).toHaveURL(/\/admin\/overview$/);
      await expect(pageAdm.getByRole('heading', { name: /Operational Overview/i })).toBeVisible();
    } finally {
      await ctxAdm.close();
    }
  });
});
