import { expect, test } from '@playwright/test';
import {
  createAndPayOrderViaApi,
  registerAndPromoteAdmin,
  registerCustomerViaApi,
  signInViaUi,
  uniqueTag,
} from './helpers/qa-env.mjs';

test.describe('Administrator Operations & Storefront Propagation', () => {
  test('creates category & product, edits price, initializes & replenishes stock, verifies storefront, and advances valid fulfillment states', async ({
    page,
    request,
  }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const tag = uniqueTag('adm-ops');
    const admin = await registerAndPromoteAdmin(request, 'ops-adm');

    // 1. Admin authentication & Overview Dashboard
    await signInViaUi(page, admin.email, admin.password);
    await page.goto('/admin/overview');
    await expect(page.getByRole('heading', { name: 'Operational Overview', level: 1 })).toBeVisible();
    await expect(page.locator('main')).toContainText(/Orders|Payments|Inventory/i);

    // 2. Category Creation via /admin/categories
    const catName = `Precision Audio ${tag}`;
    await page.goto('/admin/categories');
    await page.getByRole('button', { name: 'Add Category' }).click();
    await page.getByLabel(/^Category Name/i).fill(catName);
    await page.getByLabel(/^Description/i).fill('E2E active category description');
    await page.getByRole('button', { name: 'Create Category' }).click();
    await expect(page.locator('main')).toContainText(catName);

    // 3. Product Creation & Price Update via /admin/products
    const prodSku = `E2E-ADM-${tag.slice(-6).toUpperCase()}`;
    const prodName = `Reference Monitor ${tag}`;
    await page.goto('/admin/products');
    await page.getByRole('button', { name: 'Add Product' }).click();

    const prodDrawer = page.locator('.apf-form');
    await prodDrawer.getByLabel(/^SKU/i).fill(prodSku);
    await prodDrawer.getByLabel(/^Product Name/i).fill(prodName);
    await prodDrawer.getByLabel(/^Category/i).selectOption({ label: catName });
    await prodDrawer.getByLabel(/^Brand/i).fill('BrevikAcoustics');
    await prodDrawer.getByLabel(/^Base Price \(INR\)/i).fill('2490.00');
    await prodDrawer.getByLabel(/^Discount %/i).fill('0');
    await prodDrawer.getByLabel(/^Description/i).fill('Admin E2E precision monitor.');
    await page.getByRole('button', { name: 'Create Product' }).click();

    // Filter down to created product, edit base price 2490.00 -> 2290.00
    await page.getByLabel(/^Keyword Search/i).fill(prodName);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.locator('main')).toContainText(prodSku);

    await page.getByRole('button', { name: 'Edit' }).first().click();
    await expect(page.getByLabel(/^Product Name/i)).toHaveValue(prodName);
    await prodDrawer.getByLabel(/^Base Price \(INR\)/i).fill('2290.00');
    await page.getByRole('button', { name: 'Save Product Changes' }).click();
    await expect(page.locator('main')).toContainText('₹2,290.00');

    // 4. Inventory Initialization & Stock Replenishment via /admin/inventory
    await page.goto('/admin/inventory');
    await page.getByRole('button', { name: 'Initialize Inventory' }).click();
    const productSelect = page.getByLabel(/^Eligible Catalog Product/i);
    const matchingOption = productSelect.locator('option', { hasText: prodName });
    await expect(matchingOption).toHaveCount(1);
    const optionValue = await matchingOption.getAttribute('value');
    await productSelect.selectOption(optionValue);

    await page.getByLabel(/^Starting Available Stock/i).fill('10');
    await page.getByLabel(/^Reorder Level/i).fill('2');
    await page.getByLabel(/^Warehouse Location/i).fill('WH-E2E-01');
    const initSubmitBtn = page.getByRole('button', { name: 'Initialize Inventory' }).last();
    await expect(initSubmitBtn).toBeEnabled();
    await initSubmitBtn.click();

    // The server must filter by catalog matches before taking the first inventory page.
    await page.getByLabel(/^Search Inventory/i).fill(prodName);
    const nameLookup = page.waitForResponse((response) =>
      response.url().endsWith('/api/products/name-matches') && response.request().method() === 'POST' &&
      response.request().postDataJSON().keyword === prodName,
    );
    const filteredPage = page.waitForResponse((response) =>
      response.url().endsWith('/api/inventory/paged') && response.request().method() === 'POST' &&
      response.request().postDataJSON().search === prodName,
    );
    await page.getByRole('button', { name: 'Apply Filters' }).click();
    const [names, response] = await Promise.all([nameLookup, filteredPage]);
    expect(names.status()).toBe(200);
    const lookup = (await names.json()).data;
    expect(lookup.tooMany).toBe(false);
    const match = lookup.matches.find((item) => item.name === prodName);
    expect(match).toBeDefined();
    expect(response.request().postDataJSON().nameMatches).toContain(match.id);
    expect(response.status()).toBe(200);
    const { data } = await response.json();
    expect(data.number).toBe(0);
    expect(data.content.length).toBeLessThanOrEqual(data.size);
    expect(data.content.some((row) => row.sku === prodSku)).toBe(true);
    const invRow = page.locator('tr', { hasText: prodName }).first();
    await expect(invRow).toBeVisible();
    await invRow.getByRole('button', { name: 'Manage Stock' }).click();
    await page.getByLabel(/^Add Stock \(\+ Units\)/i).fill('5');
    await page.getByRole('button', { name: 'Confirm Add +5 Units' }).click();

    // Verify 15 available in inventory view
    await expect(invRow).toContainText('15');

    // 5. Verify changes on customer storefront (category browse + PDP link from inventory row)
    const pdpHref = await invRow.locator('a[href^="/products/"]').getAttribute('href');
    expect(pdpHref).toMatch(/^\/products\/(\d+)$/);
    const newProductId = Number(pdpHref.split('/').pop());

    await page.goto(pdpHref);
    await expect(page.getByRole('heading', { name: prodName })).toBeVisible();
    await expect(page.locator('main')).toContainText('₹2,290.00');
    await expect(page.locator('main')).toContainText('15 in stock');
    await expect(page.locator('main')).toContainText(catName);

    // 6. Settle an order for this new product, then run Admin valid fulfillment transitions via /admin/orders/:id
    const buyer = await registerCustomerViaApi(request, 'fulfill-buyer');
    const { order } = await createAndPayOrderViaApi(request, buyer.token, newProductId, 1);

    await page.goto(`/admin/orders/${order.id}`);
    await expect(page.locator('main')).toContainText(order.orderNumber);
    await expect(page.locator('main')).toContainText('CONFIRMED');

    const transitions = [
      { button: /Processing/i, confirm: /Processing/i, expectedState: 'PROCESSING' },
      { button: /Shipped/i, confirm: /Shipped/i, expectedState: 'SHIPPED' },
      { button: /Out for Delivery/i, confirm: /Out for Delivery/i, expectedState: 'OUT_FOR_DELIVERY' },
      { button: /Delivered/i, confirm: /Delivered/i, expectedState: 'DELIVERED' },
    ];

    for (const step of transitions) {
      await page.getByRole('button', { name: step.button }).first().click();
      await page.getByRole('alertdialog').getByRole('button', { name: step.confirm }).click();
      await expect(page.locator('main')).toContainText(`Allowed Transitions from ${step.expectedState}`).catch(async () => {
        // Terminal DELIVERED hides Allowed Transitions heading; confirm badge text directly
        await expect(page.locator('main')).toContainText(step.expectedState);
      });
    }
    await expect(page.locator('main')).toContainText('DELIVERED');
    expect(pageErrors).toEqual([]);
  });
});
