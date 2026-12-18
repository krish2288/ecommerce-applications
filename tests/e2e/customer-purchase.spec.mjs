import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  calculateOrderTotalsCents,
  createProductWithStockViaAdminApi,
  formatInr,
  queryQaMysqlRows,
  registerAndPromoteAdmin,
  uniqueTag,
  waitForCondition,
} from './helpers/qa-env.mjs';

test.describe('Customer Purchase Journey & Cross-Service Event Verification', () => {
  test('registers customer, purchases via cart and checkout, settles payment, and verifies cross-service Kafka outcomes', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const tag = uniqueTag('cust-buy');
    const unitPriceCents = 149900; // ₹1,499.00 -> qty 1 (₹1,499 + ₹99 ship); qty 2 (₹2,998 >= ₹1,999 -> ₹0 ship + ₹539.64 tax = ₹3,537.64)
    const initialStock = 10;
    const purchaseQty = 2;

    // Seed an isolated active product + stock via verified admin API so repeated runs stay deterministic and stock checks exact
    const admin = await registerAndPromoteAdmin(request, 'seed');
    const productName = `Brevik Studio Lamp ${tag}`;
    const productSku = `E2E-LAMP-${tag.slice(-6).toUpperCase()}`;
    const product = await createProductWithStockViaAdminApi(request, admin.token, {
      name: productName,
      sku: productSku,
      categoryId: 1,
      price: unitPriceCents / 100,
      initialStock,
    });

    const customerEmail = `${tag}@brevik.test`;
    const customerPassword = `CustPass!${tag.slice(-5)}9`;

    // 1. Register & authenticate via UI
    await page.goto('/auth/register');
    await page.getByLabel(/^First name/i).fill('Nora');
    await page.getByLabel(/^Last name/i).fill('Lindqvist');
    await page.getByLabel(/^Email address/i).fill(customerEmail);
    await page.getByLabel(/^Phone number/i).fill('+15550104433');
    await page.getByLabel(/^Password/i).fill(customerPassword);
    await page.getByLabel(/^Confirm password/i).fill(customerPassword);
    await page.getByRole('button', { name: 'Create Account' }).click();

    await page.waitForURL((url) => url.pathname === '/' || url.pathname === '/catalog');
    await expect(page.getByRole('banner')).toContainText('Nora');

    // 2. Discover isolated product via search UI & open PDP
    await page.goto(`/catalog/search?q=${encodeURIComponent(tag)}`);
    const productLink = page.getByRole('link', { name: productName }).first();
    await expect(productLink).toBeVisible();
    await productLink.click();

    await expect(page).toHaveURL(new RegExp(`/products/${product.id}$`));
    await expect(page.getByRole('heading', { name: productName })).toBeVisible();
    await expect(page.locator('main')).toContainText('₹1,499.00');
    await expect(page.locator('main')).toContainText(`${initialStock} in stock`);

    // 3. Add to bag & navigate to /cart cleanly after backend POST /api/cart confirmation
    await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/cart') && res.request().method() === 'POST' && res.ok()),
      page.getByRole('button', { name: new RegExp(`Add ${productName} to shopping bag`, 'i') }).click(),
    ]);
    await page.goto('/cart');
    await expect(page.locator('main')).toContainText(productName);
    await expect(page.locator('main')).toContainText('₹1,499.00');

    // 4. Change quantity in Cart (1 -> 2) with explicit Update button
    await page.getByRole('button', { name: 'Increase quantity' }).first().click();
    const updateQtyBtn = page.getByRole('button', { name: 'Update' }).first();
    if (await updateQtyBtn.isVisible()) {
      await updateQtyBtn.click();
    }

    const expected = calculateOrderTotalsCents(unitPriceCents, purchaseQty);
    await expect(page.locator('main')).toContainText(formatInr(expected.subtotalCents));

    // 5. Proceed to Checkout & validate shipping form guards before filling valid destination
    await page.getByRole('button', { name: /Proceed to Checkout/i }).click();
    await expect(page).toHaveURL(/\/checkout$/);

    const placeOrderBtn = page.getByRole('button', { name: /Place Order/i });
    await expect(placeOrderBtn).toBeDisabled();

    await page.getByLabel(/^Recipient Full Name/i).fill('Nora Lindqvist');
    await page.getByLabel(/^Contact Phone/i).fill('+919820012345');
    await page.getByLabel(/^Address Line 1/i).fill('450 Indiranagar 100ft Rd');
    await page.getByLabel(/^City/i).fill('Bengaluru');
    await page.getByLabel(/^State or Region/i).fill('Karnataka');
    await page.getByLabel(/^Postal Code/i).fill('560038');
    await page.getByLabel(/^Country/i).fill('India');

    await expect(page.locator('main')).toContainText(formatInr(expected.subtotalCents));
    await expect(page.locator('main')).toContainText(formatInr(expected.taxCents));
    await expect(page.locator('main')).toContainText(formatInr(expected.shippingCents));
    await expect(page.locator('main')).toContainText(formatInr(expected.finalCents));

    // 6. Create Order & poll cleanly for Kafka Inventory Reservation (no arbitrary sleep)
    await expect(placeOrderBtn).toBeEnabled();
    await placeOrderBtn.click();
    await page.waitForURL(/\/checkout\/order\/(\d+)$/);
    const orderId = Number(new URL(page.url()).pathname.split('/').pop());
    expect(orderId).toBeGreaterThan(0);

    const continueToPaymentBtn = page.getByRole('button', { name: /Continue to Payment/i });
    await expect(continueToPaymentBtn).toBeEnabled({ timeout: 25_000 });
    await expect(page.locator('main')).toContainText(formatInr(expected.finalCents));

    // 7. Complete simulated CARD payment
    await continueToPaymentBtn.click();
    await page.waitForURL(new RegExp(`/checkout/payment/${orderId}$`));

    const cardRadio = page.locator('#brevik-pay-method-CARD');
    if (!(await cardRadio.isChecked())) {
      await cardRadio.check({ force: true });
    }
    const payBtn = page.getByRole('button', { name: new RegExp(`Pay ${formatInr(expected.finalCents).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i') });
    await expect(payBtn).toBeEnabled();
    await payBtn.click();

    // 8. Verify Order Confirmation & printable Receipt
    await page.waitForURL(new RegExp(`/orders/${orderId}/confirmation$`), { timeout: 30_000 });
    const mainText = page.locator('main');
    await expect(mainText).toContainText(/ORD-/);
    await expect(mainText).toContainText(/PAY-/);
    await expect(mainText).toContainText(formatInr(expected.finalCents));
    await expect(mainText).toContainText('Simulated Payment Receipt');
    await expect(mainText).toContainText(productName);

    // 9. Verify Shopping Bag cleared cleanly after purchase
    await page.goto('/cart');
    await expect(page.locator('main')).toContainText(/Your shopping bag is empty/i);

    // 10. Verify Customer Order History, Order Detail, Payment History, Payment Detail, & Notifications
    await page.goto('/account/orders');
    await expect(page.locator('main')).toContainText(/ORD-/);
    await page.goto(`/account/orders/${orderId}`);
    await expect(page.locator('main')).toContainText('Confirmed');
    await expect(page.locator('main')).toContainText(formatInr(expected.finalCents));

    await page.goto('/account/payments');
    await expect(page.locator('main')).toContainText(/PAY-/);
    await expect(page.locator('main')).toContainText(formatInr(expected.finalCents));

    // Look up customer's JWT-backed payment record to inspect exact paymentId & verify detail view
    const loginRes = await request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: customerEmail, password: customerPassword },
    });
    const custLogin = (await loginRes.json()).data;
    const payLookupRes = await request.get(`${BASE_URL}/api/payments/order/${orderId}`, {
      headers: { authorization: `Bearer ${custLogin.token}` },
    });
    expect(payLookupRes.status()).toBe(200);
    const paymentDto = (await payLookupRes.json()).data;
    expect(paymentDto.status).toBe('COMPLETED');

    await page.goto(`/account/payments/${paymentDto.id}`);
    await expect(page.locator('main')).toContainText(paymentDto.paymentReference);
    await expect(page.locator('main')).toContainText('Settled');

    // 11. Cross-service Kafka + Isolated QA MySQL state verification (bounded poll for async notification)
    const dbOutcome = await waitForCondition(
      () => {
        const invRows = queryQaMysqlRows(
          `SELECT available_quantity, reserved_quantity FROM ecommerce_inventory_qa.inventory WHERE product_id = ${product.id};`,
        );
        const ordRows = queryQaMysqlRows(
          `SELECT order_number, order_status, payment_status, inventory_status, payment_claim_status, final_amount, currency FROM ecommerce_order_qa.orders WHERE id = ${orderId};`,
        );
        const payRows = queryQaMysqlRows(
          `SELECT payment_reference, status, amount, refunded_amount, order_id, currency FROM ecommerce_payment_qa.payments WHERE id = ${paymentDto.id};`,
        );
        const notifRows = queryQaMysqlRows(
          `SELECT type, delivery_status FROM ecommerce_notification_qa.notifications WHERE customer_id = ${Number(custLogin.userId)} AND order_id = ${orderId};`,
        );
        if (
          invRows.length === 1 &&
          Number(invRows[0][1]) === 0 &&
          ordRows.length === 1 &&
          ordRows[0][1] === 'CONFIRMED' &&
          ordRows[0][2] === 'COMPLETED' &&
          ordRows[0][3] === 'CONFIRMED' &&
          ordRows[0][4] === 'COMPLETED' &&
          payRows.length === 1 &&
          payRows[0][1] === 'COMPLETED' &&
          notifRows.length >= 1
        ) {
          return { inv: invRows[0], ord: ordRows[0], pay: payRows[0], notif: notifRows };
        }
        return null;
      },
      { timeoutMs: 25_000, intervalMs: 500, label: 'cross-service MySQL + Kafka convergence' },
    );

    expect(Number(dbOutcome.inv[0])).toBe(initialStock - purchaseQty); // available deducted cleanly
    expect(Number(dbOutcome.inv[1])).toBe(0); // reserved cleared after deduction
    expect(dbOutcome.ord[1]).toBe('CONFIRMED');
    expect(dbOutcome.ord[2]).toBe('COMPLETED');
    expect(dbOutcome.ord[3]).toBe('CONFIRMED');
    expect(dbOutcome.ord[4]).toBe('COMPLETED'); // payment_claim_status
    expect(Number(dbOutcome.ord[5])).toBeCloseTo(expected.finalCents / 100, 2);
    expect(dbOutcome.ord[6]).toBe('INR');
    expect(dbOutcome.pay[0]).toBe(paymentDto.paymentReference);
    expect(dbOutcome.pay[1]).toBe('COMPLETED');
    expect(Number(dbOutcome.pay[3])).toBe(0);
    expect(Number(dbOutcome.pay[4])).toBe(orderId);
    expect(dbOutcome.pay[5]).toBe('INR');

    await page.goto('/account/notifications');
    await expect(page.locator('main')).toContainText(dbOutcome.ord[0]);
    expect(pageErrors).toEqual([]);
  });
});
