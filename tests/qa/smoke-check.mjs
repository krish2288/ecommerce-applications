const baseUrl = `http://127.0.0.1:${process.env.BREVIK_SPA_PORT || '4200'}`;
const adminToken = process.env.BREVIK_SMOKE_ADMIN_TOKEN || '';

const checks = [];
const started = Date.now();
const REQUEST_TIMEOUT_MS = 15_000;
const TOTAL_DEADLINE_MS = 60_000;

async function fetchBounded(url, options = {}) {
  const remaining = TOTAL_DEADLINE_MS - (Date.now() - started);
  if (remaining <= 0) {
    throw new Error(`Smoke suite exceeded total budget (${TOTAL_DEADLINE_MS}ms) before ${url}`);
  }
  const budget = Math.min(REQUEST_TIMEOUT_MS, remaining);
  return fetch(url, { ...options, signal: AbortSignal.timeout(budget) });
}

async function runCheck(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    checks.push({ name, status: 'PASS', durationMs: Date.now() - t0, detail });
  } catch (err) {
    checks.push({ name, status: 'FAIL', durationMs: Date.now() - t0, error: err instanceof Error ? err.message : String(err) });
  }
}

await runCheck('spa-index', async () => {
  const r = await fetchBounded(`${baseUrl}/`);
  if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}`);
  const html = await r.text();
  if (!html.includes('BREVIK')) throw new Error('SPA HTML missing BREVIK marker');
  return 'HTTP 200 + BREVIK shell';
});

await runCheck('catalog-categories', async () => {
  const r = await fetchBounded(`${baseUrl}/api/categories`);
  if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}`);
  const j = await r.json();
  const count = Array.isArray(j.data) ? j.data.length : 0;
  if (count < 8) throw new Error(`Expected >= 8 seeded categories, got ${count}`);
  return `categories=${count}`;
});

await runCheck('catalog-products-and-inventory', async () => {
  const r = await fetchBounded(`${baseUrl}/api/products?page=0&size=10`);
  if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}`);
  const j = await r.json();
  const total = j.data?.totalElements ?? 0;
  if (total < 31) throw new Error(`Expected >= 31 seeded products, got ${total}`);
  const firstId = j.data?.content?.[0]?.id;
  if (!firstId) throw new Error('Missing first product id');
  const ir = await fetchBounded(`${baseUrl}/api/inventory/${firstId}`);
  if (ir.status !== 200) throw new Error(`Expected inventory 200 for product ${firstId}, got ${ir.status}`);
  return `products=${total}, sampleInventory=${firstId}:200`;
});

await runCheck('gateway-unauthenticated-guard', async () => {
  const r1 = await fetchBounded(`${baseUrl}/api/orders/my`);
  const r2 = await fetchBounded(`${baseUrl}/api/payments/1/refunds/lookup?idempotencyKey=probe`);
  if (r1.status !== 401 || r2.status !== 401) {
    throw new Error(`Expected 401/401, got ${r1.status}/${r2.status}`);
  }
  return '401/401';
});

await runCheck('customer-auth-and-rbac', async () => {
  const tag = Date.now();
  const pw = `Smoke${tag.toString(36)}!A9`;
  const email = `smoke.cust.${tag}@brevik.test`;
  const reg = await fetchBounded(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ firstName: 'Smoke', lastName: 'Customer', email, password: pw }),
  });
  if (!reg.ok) throw new Error(`Customer register failed with ${reg.status}`);
  const regJson = await reg.json();
  const token = regJson.data?.token;
  if (!token) throw new Error('Customer JWT missing in register response');

  const hdrs = { authorization: `Bearer ${token}` };
  const myOrders = await fetchBounded(`${baseUrl}/api/orders/my`, { headers: hdrs });
  const unread = await fetchBounded(`${baseUrl}/api/notifications/unread-count`, { headers: hdrs });
  const admStats = await fetchBounded(`${baseUrl}/api/orders/stats`, { headers: hdrs });
  const lookup = await fetchBounded(`${baseUrl}/api/payments/1/refunds/lookup?idempotencyKey=probe`, { headers: hdrs });
  if (myOrders.status !== 200 || unread.status !== 200) {
    throw new Error(`Expected customer 200/200, got ${myOrders.status}/${unread.status}`);
  }
  if (admStats.status !== 403 || lookup.status !== 403) {
    throw new Error(`Expected RBAC 403/403, got ${admStats.status}/${lookup.status}`);
  }
  return 'orders=200, unread=200, adminGuards=403/403';
});

if (adminToken) {
  await runCheck('admin-stats-and-notifications', async () => {
    const hdrs = { authorization: `Bearer ${adminToken}` };
    const os = await fetchBounded(`${baseUrl}/api/orders/stats`, { headers: hdrs });
    const ps = await fetchBounded(`${baseUrl}/api/payments/stats`, { headers: hdrs });
    const ns = await fetchBounded(`${baseUrl}/api/notifications/admin?page=0&size=5`, { headers: hdrs });
    if (os.status !== 200 || ps.status !== 200 || ns.status !== 200) {
      throw new Error(`Expected admin 200/200/200, got ${os.status}/${ps.status}/${ns.status}`);
    }
    return 'ordersStats=200, paymentsStats=200, notificationsAdmin=200';
  });
}

const failed = checks.filter((c) => c.status !== 'PASS').length;
const summary = {
  passed: checks.length - failed,
  failed,
  total: checks.length,
  durationMs: Date.now() - started,
  checks,
};
console.log(JSON.stringify(summary, null, 2));
if (failed > 0) process.exit(1);
