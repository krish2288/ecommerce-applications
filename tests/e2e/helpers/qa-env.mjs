import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const BASE_URL = `http://127.0.0.1:${process.env.BREVIK_SPA_PORT || '4200'}`;

export function uniqueTag(prefix = 'e2e') {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}-${ts}-${rand}`;
}

export function formatUsd(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Matches backend OrderService pricing: 18% HALF_UP tax and $9.99 shipping below $100.00.
 */
export function calculateOrderTotalsCents(unitPriceCents, quantity) {
  const subtotalCents = unitPriceCents * quantity;
  const taxCents = Math.floor((subtotalCents * 18 + 50) / 100);
  const shippingCents = subtotalCents >= 10_000 ? 0 : 999;
  const finalCents = subtotalCents + taxCents + shippingCents;
  return { subtotalCents, taxCents, shippingCents, finalCents };
}

export async function waitForCondition(checkFn, { timeoutMs = 20_000, intervalMs = 300, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await checkFn();
      if (value) {
        return value;
      }
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const suffix = lastErr ? ` (last error: ${lastErr instanceof Error ? lastErr.message : String(lastErr)})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

function resolveQaRuntimeDir() {
  const explicit = process.env.BREVIK_QA_RUNTIME_DIR;
  if (explicit) {
    if (fs.existsSync(path.join(explicit, 'qa-env.json'))) {
      return explicit;
    }
    throw new Error(`Explicit BREVIK_QA_RUNTIME_DIR '${explicit}' is missing qa-env.json.`);
  }
  for (const name of ['runner-active', 'active']) {
    const candidate = path.join(REPO_ROOT, 'tests', 'qa', '.runtime', name);
    if (fs.existsSync(path.join(candidate, 'qa-env.json'))) {
      return candidate;
    }
  }
  throw new Error('Unable to locate active QA runtime qa-env.json. Start stack via Start-BrevikQaStack.ps1 first.');
}

function resolveMysqlExe() {
  const binOverride = process.env.BREVIK_MYSQL_BIN;
  if (process.platform !== 'win32') {
    return binOverride ? path.join(binOverride, 'mysql') : 'mysql';
  }
  if (binOverride) {
    const p = path.join(binOverride, 'mysql.exe');
    if (fs.existsSync(p)) return p;
  }
  for (const base of ['C:\\Program Files\\MySQL', 'D:\\dev-tools\\mysql']) {
    if (!fs.existsSync(base)) continue;
    const dirs = fs
      .readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const d of dirs) {
      const p = path.join(base, d, 'bin', 'mysql.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return 'mysql.exe';
}

export function loadQaEnv() {
  const runtimeDir = resolveQaRuntimeDir();
  const rawJson = fs.readFileSync(path.join(runtimeDir, 'qa-env.json'), 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(rawJson);
}

export function queryQaMysqlRows(sql) {
  const envCfg = loadQaEnv();
  const port = Number(envCfg.mysqlPort);
  if (!Number.isSafeInteger(port) || port <= 0 || port === 3306) {
    throw new Error(`Refusing MySQL query against non-isolated port: ${envCfg.mysqlPort}`);
  }
  const mysqlExe = resolveMysqlExe();
  const raw = execFileSync(
    mysqlExe,
    ['--no-defaults', '--protocol=TCP', '--host=127.0.0.1', `--port=${port}`, '-u', envCfg.dbUser, '-N', '-B', '-e', sql],
    {
      env: { ...process.env, MYSQL_PWD: envCfg.dbPass },
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  return raw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split('\t'));
}

export function controlQaService(action, target) {
  const runtimeDir = resolveQaRuntimeDir();
  const resultFile = path.join(runtimeDir, 'last-control.txt');
  fs.rmSync(resultFile, { force: true });
  if (process.platform === 'win32') {
    const scriptPath = path.join(REPO_ROOT, 'tests', 'qa', 'Invoke-QaServiceControl.ps1');
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-Action',
        action,
        '-Target',
        target,
        '-RuntimeDir',
        runtimeDir,
        '-ResultFile',
        resultFile,
      ],
      {
        stdio: 'ignore',
        timeout: 110_000,
      },
    );
  } else if (process.platform === 'linux') {
    const linuxController = path.join(REPO_ROOT, 'tests', 'qa', 'linux-qa-stack.mjs');
    execFileSync(
      process.execPath,
      [
        linuxController,
        'control',
        '--action',
        action,
        '--target',
        target,
        '--runtime-dir',
        runtimeDir,
        '--result-file',
        resultFile,
      ],
      {
        stdio: 'ignore',
        timeout: 140_000,
      },
    );
  } else {
    throw new Error(`Unsupported QA control platform '${process.platform}'. Supported: win32, linux.`);
  }
  if (!fs.existsSync(resultFile)) {
    throw new Error(`Service control did not produce status file for ${action} ${target}`);
  }
  return fs.readFileSync(resultFile, 'utf8').replace(/^\uFEFF/, '').trim();
}

export async function withQaOutage(target, fn) {
  let stopped = false;
  let restarted = false;
  const restart = () => {
    if (!stopped || restarted) {
      return '';
    }
    const startOut = controlQaService('start', target);
    restarted = true;
    return startOut;
  };
  try {
    stopped = true;
    const stopOut = controlQaService('stop', target);
    return await fn({ stopOut, restart });
  } finally {
    if (stopped && !restarted) {
      controlQaService('start', target);
    }
  }
}

export async function registerCustomerViaApi(request, label = 'cust') {
  const tag = uniqueTag(label);
  const email = `${tag}@brevik.test`;
  const password = `Brevik!${crypto.randomBytes(6).toString('hex')}9`;
  const firstName = 'Qa';
  const lastName = `User${tag.slice(-4).toUpperCase()}`;

  const res = await request.post(`${BASE_URL}/api/auth/register`, {
    data: { firstName, lastName, email, password },
  });
  if (res.status() !== 201) {
    throw new Error(`Synthetic customer registration failed with HTTP ${res.status()}`);
  }
  const body = await res.json();
  const data = body?.data;
  if (!data?.userId || !data?.token) {
    throw new Error('Synthetic customer register response missing userId or token');
  }
  return { userId: data.userId, token: data.token, email, password, firstName, lastName };
}

export async function registerAndPromoteAdmin(request, label = 'adm') {
  const acct = await registerCustomerViaApi(request, label);
  queryQaMysqlRows(`UPDATE ecommerce_user_qa.users SET role = 'ADMIN' WHERE id = ${Number(acct.userId)};`);
  const loginRes = await request.post(`${BASE_URL}/api/auth/login`, {
    data: { email: acct.email, password: acct.password },
  });
  if (loginRes.status() !== 200) {
    throw new Error(`Promoted admin login failed with HTTP ${loginRes.status()}`);
  }
  const loginBody = await loginRes.json();
  if (loginBody?.data?.role !== 'ADMIN' || !loginBody?.data?.token) {
    throw new Error(`Admin role promotion check failed for userId ${acct.userId}`);
  }
  return { ...acct, token: loginBody.data.token, role: 'ADMIN' };
}

export async function signInViaUi(page, email, password) {
  await page.goto('/auth/login');
  await page.getByLabel(/^Email address/i).fill(email);
  await page.getByLabel(/^Password/i).fill(password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/auth/')),
    page.getByRole('button', { name: 'Sign In' }).click(),
  ]);
}

export async function createProductWithStockViaAdminApi(request, adminToken, { name, sku, categoryId = 1, price = 60, initialStock = 10 }) {
  const hdrs = { authorization: `Bearer ${adminToken}` };
  const prodRes = await request.post(`${BASE_URL}/api/products`, {
    headers: hdrs,
    data: {
      name,
      sku,
      description: 'Automated E2E test product with verified stock.',
      price,
      discountPercentage: 0,
      brand: 'BrevikQA',
      categoryId,
    },
  });
  if (prodRes.status() !== 201) {
    throw new Error(`Admin product setup failed: HTTP ${prodRes.status()} ${await prodRes.text()}`);
  }
  const prod = (await prodRes.json()).data;

  const invRes = await request.post(`${BASE_URL}/api/inventory`, {
    headers: hdrs,
    data: {
      productId: prod.id,
      sku: prod.sku,
      availableQuantity: initialStock,
      reorderLevel: 2,
      warehouseLocation: 'WH-QA-E2E',
    },
  });
  if (invRes.status() !== 201) {
    throw new Error(`Admin inventory init failed: HTTP ${invRes.status()} ${await invRes.text()}`);
  }
  return prod;
}

export async function createReservedOrderViaApi(
  request,
  customerToken,
  productId,
  quantity = 1,
  { timeoutMs = 25_000 } = {},
) {
  const hdrs = { authorization: `Bearer ${customerToken}` };
  const orderKey = uniqueTag('ord');
  const orderRes = await request.post(`${BASE_URL}/api/orders`, {
    headers: { ...hdrs, 'Idempotency-Key': orderKey },
    data: {
      shippingAddress: 'Ada Lovelace, 100 Precision Way, Seattle, WA 98101, US (+15550101234)',
      items: [{ productId, quantity }],
    },
  });
  if (orderRes.status() !== 201) {
    throw new Error(`Order fixture create failed: HTTP ${orderRes.status()} ${await orderRes.text()}`);
  }
  const createdOrder = (await orderRes.json()).data;

  return waitForCondition(
    async () => {
      const r = await request.get(`${BASE_URL}/api/orders/${createdOrder.id}`, { headers: hdrs });
      if (r.status() !== 200) return null;
      const o = (await r.json()).data;
      if (o?.inventoryStatus === 'RESERVED') return o;
      return null;
    },
    { timeoutMs, intervalMs: 400, label: `Order #${createdOrder.id} RESERVED` },
  );
}

export async function createAndPayOrderViaApi(request, customerToken, productId, quantity = 1) {
  const hdrs = { authorization: `Bearer ${customerToken}` };
  const reservedOrder = await createReservedOrderViaApi(request, customerToken, productId, quantity);

  const payKey = uniqueTag('pay');
  const payRes = await request.post(`${BASE_URL}/api/payments`, {
    headers: { ...hdrs, 'Idempotency-Key': payKey },
    data: {
      orderId: reservedOrder.id,
      amount: reservedOrder.finalAmount,
      paymentMethod: 'CARD',
    },
  });
  if (![201, 202].includes(payRes.status())) {
    throw new Error(`Payment fixture initiation failed: HTTP ${payRes.status()} ${await payRes.text()}`);
  }
  const payment = (await payRes.json()).data;

  const settledOrder = await waitForCondition(
    async () => {
      const r = await request.get(`${BASE_URL}/api/orders/${reservedOrder.id}`, { headers: hdrs });
      if (r.status() !== 200) return null;
      const o = (await r.json()).data;
      if (o?.orderStatus === 'CONFIRMED' && o?.inventoryStatus === 'CONFIRMED') return o;
      return null;
    },
    { timeoutMs: 25_000, intervalMs: 400, label: `Order #${reservedOrder.id} CONFIRMED` },
  );

  return { order: settledOrder, payment };
}

function toBase64Url(input) {
  return Buffer.from(input).toString('base64url');
}

export function mintSignedJwt({
  subject,
  email,
  role,
  expiresInSeconds = 300,
  secretOverrideB64 = null,
}) {
  const secretB64 = secretOverrideB64 || loadQaEnv().jwtSecret;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const claims = {
    ...(subject !== undefined ? { sub: String(subject) } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(role !== undefined ? { role } : {}),
    iat: nowSec,
    exp: nowSec + expiresInSeconds,
  };
  const payload = toBase64Url(JSON.stringify(claims));
  const unsigned = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', Buffer.from(String(secretB64).trim(), 'base64'))
    .update(unsigned)
    .digest('base64url');
  return `${unsigned}.${signature}`;
}

export function tamperJwtPayload(token, patchClaims) {
  const parts = String(token).split('.');
  if (parts.length !== 3) {
    throw new Error('Expected a 3-part compact JWT');
  }
  const existing = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const updated = toBase64Url(JSON.stringify({ ...existing, ...patchClaims }));
  return `${parts[0]}.${updated}.${parts[2]}`;
}
