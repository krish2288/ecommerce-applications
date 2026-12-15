import { expect, test } from '@playwright/test';
import {
  BASE_URL,
  calculateOrderTotalsCents,
  createAndPayOrderViaApi,
  createProductWithStockViaAdminApi,
  formatUsd,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  signInViaUi,
  uniqueTag,
} from './helpers/qa-env.mjs';

test.describe('Payment & Refund Lifecycle (Simulated Gateway Only)', () => {
  test('executes Admin partial refund and verifies balances, independent ledgers, and customer receipt state', async ({
    browser,
    request,
  }) => {
    const tag = uniqueTag('ref-part');
    const admin = await registerAndPromoteAdmin(request, 'ref-adm1');
    const customer = await registerCustomerViaApi(request, 'ref-cust1');

    const unitPriceCents = 8000; // $80.00 -> tax $14.40 + shipping $9.99 = $104.39
    const expected = calculateOrderTotalsCents(unitPriceCents, 1);
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Refundable Unit ${tag}`,
      sku: `E2E-RF-${tag.slice(-6).toUpperCase()}`,
      price: unitPriceCents / 100,
      initialStock: 5,
    });
    const { order, payment } = await createAndPayOrderViaApi(request, customer.token, prod.id, 1);

    const partialRefundCents = 2500; // $25.00
    const remainingCents = expected.finalCents - partialRefundCents;

    // 1. Admin issues partial refund via UI
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    try {
      await signInViaUi(adminPage, admin.email, admin.password);
      await adminPage.goto(`/admin/payments/${payment.id}`);
      await expect(adminPage.locator('main')).toContainText(payment.paymentReference);

      await adminPage.getByRole('button', { name: 'Partial Refund' }).click();
      await adminPage.getByLabel(/^Refund Amount \(USD\)/i).fill('25.00');
      await adminPage.getByLabel(/^Refund Reason \(Audit Trail\)/i).fill('Customer partial satisfaction adjustment');
      await adminPage.getByRole('button', { name: 'Review Refund' }).click();
      await adminPage.getByRole('alertdialog').getByRole('button', { name: 'Issue Refund' }).click();

      await expect(adminPage.locator('main')).toContainText(/Partially refunded|Settled \(partially refunded\)/i);
      const adminSummary = adminPage.locator('section[aria-label="Financial summary"] dl.apd__kv-list');
      await expect(
        adminSummary.locator('div', { has: adminPage.locator('dt', { hasText: 'Completed Refunds' }) }).locator('dd'),
      ).toContainText(formatUsd(partialRefundCents));
      await expect(
        adminSummary
          .locator('div', { has: adminPage.locator('dt', { hasText: 'Remaining Financial Balance' }) })
          .locator('dd'),
      ).toContainText(formatUsd(remainingCents));
      await expect(adminPage.locator('main')).toContainText('CHARGE');
      await expect(adminPage.locator('main')).toContainText('REFUND');
    } finally {
      await adminCtx.close();
    }

    // 2. Customer verifies partial refund ledger, balances, and receipt wording
    const custCtx = await browser.newContext();
    const custPage = await custCtx.newPage();
    try {
      await signInViaUi(custPage, customer.email, customer.password);
      await custPage.goto(`/account/payments/${payment.id}`);
      await expect(custPage.locator('main')).toContainText('Partially refunded');
      const custSummary = custPage.locator('section[aria-labelledby="pd-monetary-heading"] dl.pd-summary__facts');
      await expect(
        custSummary
          .locator('.pd-summary__fact', { has: custPage.locator('dt', { hasText: 'Verified Refunded Amount' }) })
          .locator('dd'),
      ).toContainText(formatUsd(partialRefundCents));
      await expect(
        custSummary
          .locator('.pd-summary__fact', { has: custPage.locator('dt', { hasText: 'Remaining Refundable Balance' }) })
          .locator('dd'),
      ).toContainText(formatUsd(remainingCents));
      await expect(custPage.locator('main')).toContainText('Refund-adjusted simulated receipt is available showing verified partial refund totals.');
      await expect(custPage.getByRole('link', { name: 'View Refund-Adjusted Receipt' })).toBeVisible();

      await custPage.goto(`/orders/${order.id}/confirmation`);
      await expect(custPage.locator('main')).toContainText('Simulated Payment Receipt');
      await expect(custPage.locator('main')).toContainText(formatUsd(partialRefundCents));
      await expect(custPage.getByRole('button', { name: /Print \/ Save Receipt as PDF/i }).first()).toBeVisible();
    } finally {
      await custCtx.close();
    }

    // Confirm backend independent refund ledger parity
    const ledgerRes = await request.get(`${BASE_URL}/api/payments/${payment.id}/refunds`, {
      headers: { authorization: `Bearer ${customer.token}` },
    });
    expect(ledgerRes.status()).toBe(200);
    const refunds = (await ledgerRes.json()).data;
    expect(refunds).toHaveLength(1);
    expect(refunds[0].status).toBe('COMPLETED');
    expect(Math.round(refunds[0].amount * 100)).toBe(partialRefundCents);
  });

  test('executes Admin full refund on a separate order and verifies zero remaining balance and full-refund receipt state', async ({
    browser,
    request,
  }) => {
    const tag = uniqueTag('ref-full');
    const admin = await registerAndPromoteAdmin(request, 'ref-adm2');
    const customer = await registerCustomerViaApi(request, 'ref-cust2');

    const unitPriceCents = 11000; // $110.00 -> free shipping -> $110.00 + $19.80 tax = $129.80
    const expected = calculateOrderTotalsCents(unitPriceCents, 1);
    const prod = await createProductWithStockViaAdminApi(request, admin.token, {
      name: `Full Refund Item ${tag}`,
      sku: `E2E-FR-${tag.slice(-6).toUpperCase()}`,
      price: unitPriceCents / 100,
      initialStock: 5,
    });
    const { order, payment } = await createAndPayOrderViaApi(request, customer.token, prod.id, 1);

    // 1. Admin issues full refund via UI
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    try {
      await signInViaUi(adminPage, admin.email, admin.password);
      await adminPage.goto(`/admin/payments/${payment.id}`);
      await adminPage.getByRole('button', { name: 'Refund Remaining Balance' }).click();
      await adminPage.getByLabel(/^Refund Reason \(Audit Trail\)/i).fill('Full simulated refund for E2E verification');
      await adminPage.getByRole('button', { name: 'Review Refund' }).click();
      await adminPage.getByRole('alertdialog').getByRole('button', { name: 'Issue Refund' }).click();

      await expect(adminPage.locator('main')).toContainText(/Refunded|Settled \(fully refunded\)/i);
      const adminSummary = adminPage.locator('section[aria-label="Financial summary"] dl.apd__kv-list');
      await expect(
        adminSummary
          .locator('div', { has: adminPage.locator('dt', { hasText: 'Remaining Financial Balance' }) })
          .locator('dd'),
      ).toContainText('$0.00 (fully refunded)');
      await expect(
        adminSummary.locator('div', { has: adminPage.locator('dt', { hasText: 'Completed Refunds' }) }).locator('dd'),
      ).toContainText(formatUsd(expected.finalCents));
    } finally {
      await adminCtx.close();
    }

    // 2. Customer verifies final REFUNDED status, $0.00 remaining balance, and adjusted receipt wording
    const custCtx = await browser.newContext();
    const custPage = await custCtx.newPage();
    try {
      await signInViaUi(custPage, customer.email, customer.password);
      await custPage.goto(`/account/payments/${payment.id}`);
      await expect(custPage.locator('main')).toContainText('Fully refunded');
      const custSummary = custPage.locator('section[aria-labelledby="pd-monetary-heading"] dl.pd-summary__facts');
      await expect(
        custSummary
          .locator('.pd-summary__fact', { has: custPage.locator('dt', { hasText: 'Verified Refunded Amount' }) })
          .locator('dd'),
      ).toContainText(formatUsd(expected.finalCents));
      await expect(
        custSummary
          .locator('.pd-summary__fact', { has: custPage.locator('dt', { hasText: 'Remaining Refundable Balance' }) })
          .locator('dd'),
      ).toContainText('$0.00');
      await expect(custPage.locator('main')).toContainText('Refund-adjusted simulated receipt is available showing full refund details ($0.00 net settled).');
      await expect(custPage.getByRole('link', { name: 'View Refund-Adjusted Receipt' })).toBeVisible();

      await custPage.goto(`/orders/${order.id}/confirmation`);
      await expect(custPage.locator('main')).toContainText(/refunded/i);
      await expect(custPage.locator('main')).toContainText('$0.00');
    } finally {
      await custCtx.close();
    }

    const fullPayRes = await request.get(`${BASE_URL}/api/payments/${payment.id}`, {
      headers: { authorization: `Bearer ${customer.token}` },
    });
    expect(fullPayRes.status()).toBe(200);
    const fullPay = (await fullPayRes.json()).data;
    expect(fullPay.status).toBe('REFUNDED');
    expect(Math.round(fullPay.refundedAmount * 100)).toBe(expected.finalCents);
  });
});
