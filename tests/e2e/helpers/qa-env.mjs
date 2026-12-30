import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertSafePathWithinDir,
  evaluateOwnedProcessIdentity,
  extractSessionSecrets,
  getExpectedTargetPort,
  isPortOpen,
  isValidTargetPort,
  sanitizeDiagnosticText,
  sanitizeErrorObject,
  validateAttemptId,
  validateRuntimeSession,
} from '../../qa/linux-qa-stack.mjs';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const BASE_URL = `http://127.0.0.1:${process.env.BREVIK_SPA_PORT || '4200'}`;

export function uniqueTag(prefix = 'e2e') {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}-${ts}-${rand}`;
}

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatInr(cents) {
  return inrFormatter.format(cents / 100);
}

/**
 * Matches backend OrderService GST-inclusive pricing for default 18% test items and ₹99.00 shipping below ₹1,999.00.
 */
export function calculateOrderTotalsCents(unitPriceCents, quantity, gstRatePercent = 18) {
  const subtotalCents = unitPriceCents * quantity;
  const shippingCents = subtotalCents >= 199_900 ? 0 : 9_900;
  const finalCents = subtotalCents + shippingCents;
  const denom = 100 + gstRatePercent;
  const taxCents = gstRatePercent > 0 ? Math.floor((2 * finalCents * gstRatePercent + denom) / (2 * denom)) : 0;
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

const CONTROL_STOP_SAFE_STATUSES = new Set(['ALREADY_EXITED', 'ALREADY_STOPPED', 'STOPPED_GRACEFUL', 'STOPPED_FORCE', 'STOPPED_DOCKER_FALLBACK']);

function readSessionSecrets(runtimeDir) {
  try {
    const envPath = path.join(runtimeDir, 'qa-env.json');
    if (!fs.existsSync(envPath)) return [];
    const envData = JSON.parse(fs.readFileSync(envPath, 'utf8'));
    return extractSessionSecrets(envData);
  } catch {
    return [];
  }
}

function readControlFailureContext(runtimeDir, diagFile, err, extraSecrets = []) {
  const parts = [];
  if (err?.stderr) {
    const cleanErr = sanitizeDiagnosticText(String(err.stderr), { maxBytes: 1200, keepTail: true, extraSecrets });
    if (cleanErr.trim()) parts.push(`stderr=${cleanErr.trim()}`);
  }
  if (err?.stdout) {
    const cleanOut = sanitizeDiagnosticText(String(err.stdout), { maxBytes: 600, keepTail: true, extraSecrets });
    if (cleanOut.trim()) parts.push(`stdout=${cleanOut.trim()}`);
  }
  try {
    if (diagFile && fs.existsSync(diagFile)) {
      const diag = JSON.parse(fs.readFileSync(diagFile, 'utf8'));
      const summary = {
        attemptId: diag.attemptId || null,
        sessionId: diag.sessionId || null,
        pid: diag.pid,
        port: diag.port,
        stopStatus: diag.stopStatus,
        preState: diag.preState?.state || null,
        postState: diag.postState?.state || null,
        error: diag.error,
      };
      parts.push(`diag=${sanitizeDiagnosticText(JSON.stringify(summary), { maxBytes: 600, extraSecrets })}`);
    }
  } catch {
    // Ignore unreadable diagnostic artifact
  }
  if (parts.length === 0) {
    parts.push(`message=${sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), { maxBytes: 600, extraSecrets })}`);
  }
  return parts.join(' | ');
}

export function parseControlResult(resultText, { action, target, platform = process.platform, expectedAttemptId = '', expectedSessionId = '', requireAttempt = false, requireSession = false } = {}) {
  const trimmed = String(resultText ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error(`Service control produced empty status file for ${action} ${target}.`);
  }
  const tokens = trimmed.split(/\s+/);
  const expectedHeader = `QA_CONTROL_${String(action).toUpperCase()}`;
  if (tokens[0] !== expectedHeader) {
    throw new Error(`Service control result header mismatch: expected '${expectedHeader}', got '${sanitizeDiagnosticText(tokens[0], { maxBytes: 80 })}'.`);
  }
  const fields = new Map();
  for (const tok of tokens.slice(1)) {
    const eq = tok.indexOf('=');
    if (eq <= 0 || eq === tok.length - 1) {
      throw new Error(`Malformed control result token '${sanitizeDiagnosticText(tok, { maxBytes: 80 })}'.`);
    }
    const k = tok.slice(0, eq);
    const v = tok.slice(eq + 1);
    if (fields.has(k)) {
      throw new Error(`Duplicate control result field '${k}'.`);
    }
    fields.set(k, v);
  }
  if (fields.get('target') !== target) {
    throw new Error(`Service control target mismatch: expected '${target}', got '${fields.get('target') ?? 'missing'}'.`);
  }
  const port = Number(fields.get('port'));
  if (!isValidTargetPort(port)) {
    throw new Error(`Service control invalid port '${fields.get('port') ?? 'missing'}'.`);
  }
  if (action === 'stop') {
    const status = fields.get('status') || '';
    if (!CONTROL_STOP_SAFE_STATUSES.has(status)) {
      throw new Error(`Service control unsafe stop status '${status}'.`);
    }
  } else if (action === 'start') {
    const pid = Number(fields.get('pid'));
    const validPid = target === 'mysql' && platform === 'linux' ? pid === 0 : Number.isSafeInteger(pid) && pid > 0;
    if (!validPid) {
      throw new Error(`Service control invalid start PID '${fields.get('pid') ?? 'missing'}'.`);
    }
  }
  const gotAttempt = fields.get('attempt') || '';
  if (requireAttempt && !gotAttempt) {
    throw new Error(`Service control missing attempt identifier for ${action} ${target}.`);
  }
  if (expectedAttemptId && gotAttempt && gotAttempt !== expectedAttemptId) {
    throw new Error(`Service control attempt mismatch: expected '${expectedAttemptId}', got '${gotAttempt}'.`);
  }
  const gotSession = fields.get('session') || '';
  if (requireSession && !gotSession) {
    throw new Error(`Service control missing session identifier for ${action} ${target}.`);
  }
  if (expectedSessionId && gotSession && gotSession !== expectedSessionId) {
    throw new Error(`Service control session mismatch: expected '${expectedSessionId}', got '${gotSession}'.`);
  }
  return { raw: trimmed, fields };
}

export async function inspectRecoveryTargetState(target, runtimeDir, opts = {}) {
  let session;
  try {
    session = validateRuntimeSession(runtimeDir, {
      platform: opts.platform,
      requireSessionId: opts.requireSessionId ?? (opts.platform ?? process.platform) === 'linux',
      expectedSessionId: opts.expectedSessionId || '',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const reason = msg.startsWith('SESSION_MISMATCH:') || msg.startsWith('QA_SESSION_MISMATCH:')
      ? 'SESSION_MISMATCH'
      : 'INVALID_MARKER';
    return { verifiedStopped: false, reason, detail: msg, sessionId: '' };
  }

  const entry = session.registry.find((e) => e?.name === target) || null;
  if (!entry || entry.kind === 'docker') {
    return { verifiedStopped: false, reason: 'INVALID_TARGET_METADATA', detail: 'Missing or non-process target entry.', sessionId: session.sessionId };
  }
  if (entry.sessionId && session.sessionId && entry.sessionId !== session.sessionId) {
    return { verifiedStopped: false, reason: 'SESSION_MISMATCH', detail: 'Target entry belongs to another session.', sessionId: session.sessionId };
  }
  const expectedPort = getExpectedTargetPort(target, session.envData);
  const entryPort = Number(entry.port);
  if (!isValidTargetPort(entryPort) || !isValidTargetPort(expectedPort) || entryPort !== expectedPort) {
    return { verifiedStopped: false, reason: 'INVALID_TARGET_METADATA', detail: `Invalid target port ${entry.port}`, sessionId: session.sessionId };
  }
  const evalFn = opts.evalIdentityFn || ((e) => evaluateOwnedProcessIdentity(e, opts.readers));
  const idStatus = evalFn(entry);
  if (idStatus === 'OWNED') {
    return { verifiedStopped: false, reason: 'STILL_RUNNING', detail: 'Target process is still alive.', sessionId: session.sessionId };
  }
  if (idStatus === 'SKIPPED_PID_REUSED') {
    return { verifiedStopped: false, reason: 'PID_REUSED', detail: 'Target PID was reused.', sessionId: session.sessionId };
  }
  if (idStatus !== 'EXITED') {
    return { verifiedStopped: false, reason: 'IDENTITY_UNVERIFIED', detail: `Unverified identity: ${idStatus}`, sessionId: session.sessionId };
  }
  const open = await (opts.isPortOpenFn ? opts.isPortOpenFn(entryPort) : isPortOpen(entryPort));
  if (open) {
    return { verifiedStopped: false, reason: 'PORT_OCCUPIED', detail: `Port ${entryPort} still open.`, sessionId: session.sessionId };
  }
  return { verifiedStopped: true, reason: 'VERIFIED_STOPPED', detail: 'Owned process exited and port released.', sessionId: session.sessionId };
}

export async function canVerifyStoppedSessionTarget(target, runtimeDir, opts = {}) {
  try {
    const res = await inspectRecoveryTargetState(target, runtimeDir, opts);
    return res.verifiedStopped;
  } catch {
    return false;
  }
}

export function controlQaService(action, target, opts = {}) {
  if (!['stop', 'start'].includes(action)) {
    throw new Error(`Invalid QA control action '${action}'.`);
  }
  if (!['catalog', 'inventory', 'order', 'payment', 'notification', 'kafka', 'mysql'].includes(target)) {
    throw new Error(`Invalid QA control target '${target}'.`);
  }
  const runtimeDir = opts.runtimeDir || resolveQaRuntimeDir();
  const attemptId = opts.attemptId !== undefined ? validateAttemptId(String(opts.attemptId)) : crypto.randomBytes(8).toString('hex');
  const expectedSessionId = typeof opts.expectedSessionId === 'string' ? opts.expectedSessionId.trim() : '';
  const logsDir = path.join(runtimeDir, 'logs');
  const defaultResultFile = path.join(logsDir, `control-result-${action}-${target}-${attemptId}.txt`);
  const resultFile = opts.resultFile
    ? assertSafePathWithinDir(opts.resultFile, runtimeDir, 'result-file')
    : defaultResultFile;
  const diagFile = path.join(logsDir, `control-${action}-${target}-${attemptId}.diag.json`);
  const execFn = opts.execFn || execFileSync;
  const platform = opts.platform || process.platform;
  const extraSecrets = readSessionSecrets(runtimeDir);

  if (!opts.execFn) {
    if (!fs.existsSync(runtimeDir) || !fs.existsSync(path.join(runtimeDir, '.brevik-qa-marker'))) {
      throw new Error(`QA_SESSION_INVALID: Missing verified QA runtime directory '${runtimeDir}'.`);
    }
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }
  }
  if (opts.resultFile && fs.existsSync(resultFile)) {
    throw new Error(`STALE_RESULT_FILE: Custom result file '${resultFile}' already exists before attempt '${attemptId}'.`);
  }

  let cmd;
  let args;
  let timeout;
  if (platform === 'win32') {
    cmd = 'powershell.exe';
    args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(REPO_ROOT, 'tests', 'qa', 'Invoke-QaServiceControl.ps1'),
      '-Action',
      action,
      '-Target',
      target,
      '-RuntimeDir',
      runtimeDir,
      '-ResultFile',
      resultFile,
    ];
    timeout = 110_000;
  } else if (platform === 'linux') {
    cmd = process.execPath;
    args = [
      path.join(REPO_ROOT, 'tests', 'qa', 'linux-qa-stack.mjs'),
      'control',
      '--action',
      action,
      '--target',
      target,
      '--runtime-dir',
      runtimeDir,
      '--result-file',
      resultFile,
      '--attempt-id',
      attemptId,
      ...(expectedSessionId ? ['--expected-session-id', expectedSessionId] : []),
      ...(opts.requireStopped ? ['--require-stopped'] : []),
    ];
    timeout = 140_000;
  } else {
    throw new Error(`Unsupported QA control platform '${platform}'. Supported: win32, linux.`);
  }

  const useWinFileStdio = !opts.execFn && platform === 'win32';
  const winStdoutFile = useWinFileStdio
    ? path.join(logsDir, `control-${action}-${target}-${attemptId}.stdout.log`)
    : '';
  const winStderrFile = useWinFileStdio
    ? path.join(logsDir, `control-${action}-${target}-${attemptId}.stderr.log`)
    : '';

  try {
    let outFd = null;
    let errFd = null;
    try {
      let stdio = ['ignore', 'pipe', 'pipe'];
      if (useWinFileStdio) {
        outFd = fs.openSync(winStdoutFile, 'w');
        errFd = fs.openSync(winStderrFile, 'w');
        stdio = ['ignore', outFd, errFd];
      }
      execFn(cmd, args, {
        encoding: 'utf8',
        stdio,
        timeout,
      });
    } catch (err) {
      if (useWinFileStdio && err && typeof err === 'object') {
        try {
          if (!err.stdout && fs.existsSync(winStdoutFile)) {
            err.stdout = fs.readFileSync(winStdoutFile, 'utf8');
          }
        } catch {
          // Ignore file read failures while collecting failure diagnostics
        }
        try {
          if (!err.stderr && fs.existsSync(winStderrFile)) {
            err.stderr = fs.readFileSync(winStderrFile, 'utf8');
          }
        } catch {
          // Ignore file read failures while collecting failure diagnostics
        }
      }
      const context = readControlFailureContext(runtimeDir, diagFile, err, extraSecrets);
      const safeErr = new Error(
        `QA service control failed (${action} ${target}, attempt=${attemptId}, status=${err?.status ?? 'err'}, signal=${err?.signal ?? 'none'}): ${context}`,
      );
      safeErr.status = err?.status;
      safeErr.signal = err?.signal;
      safeErr.code = err?.code;
      safeErr.action = action;
      safeErr.target = target;
      safeErr.attemptId = attemptId;
      throw sanitizeErrorObject(safeErr, { extraSecrets });
    } finally {
      for (const fd of [outFd, errFd]) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // Ignore close failures
          }
        }
      }
      if (useWinFileStdio) {
        for (const tmp of [winStdoutFile, winStderrFile]) {
          try {
            fs.rmSync(tmp, { force: true });
          } catch {
            // Ignore temp stdio log removal failures
          }
        }
      }
    }

    if (!fs.existsSync(resultFile)) {
      throw sanitizeErrorObject(
        new Error(`Service control did not produce status file for ${action} ${target} (attempt=${attemptId}) at '${resultFile}'.`),
        { extraSecrets },
      );
    }
    const resultText = fs.readFileSync(resultFile, 'utf8');
    const parsed = parseControlResult(resultText, {
      action,
      target,
      platform,
      expectedAttemptId: attemptId,
      expectedSessionId,
      requireAttempt: platform === 'linux' && !opts.allowLegacyResult,
      requireSession: Boolean(expectedSessionId) && platform === 'linux' && !opts.allowLegacyResult,
    });
    return parsed.raw;
  } finally {
    if (!opts.keepResultFile) {
      try {
        fs.rmSync(resultFile, { force: true });
      } catch {
        // Never mask primary control outcome or error on result cleanup failure
      }
    }
  }
}

export async function withQaOutage(target, fn, opts = {}) {
  const controlFn = opts.controlFn || controlQaService;
  const runtimeDir = opts.runtimeDir || (() => {
    try {
      return resolveQaRuntimeDir();
    } catch {
      return '';
    }
  })();
  const extraSecrets = runtimeDir ? readSessionSecrets(runtimeDir) : [];
  let expectedSessionId = typeof opts.expectedSessionId === 'string' ? opts.expectedSessionId.trim() : '';
  if (!expectedSessionId && runtimeDir && process.platform === 'linux') {
    try {
      expectedSessionId = validateRuntimeSession(runtimeDir, { requireSessionId: true }).sessionId;
    } catch {
      expectedSessionId = '';
    }
  }
  const sharedControlOpts = {
    ...(runtimeDir ? { runtimeDir } : {}),
    ...(expectedSessionId ? { expectedSessionId } : {}),
  };
  let stopped = false;
  let needsVerifiedRecovery = false;
  let restarted = false;
  let hasPrimaryErr = false;
  let primaryErr = null;
  let result;
  const restart = () => {
    if (!stopped || restarted) {
      return '';
    }
    const startOut = controlFn('start', target, Object.keys(sharedControlOpts).length > 0 ? sharedControlOpts : undefined);
    restarted = true;
    return startOut;
  };
  try {
    const stopOut = controlFn('stop', target, Object.keys(sharedControlOpts).length > 0 ? sharedControlOpts : undefined);
    stopped = true;
    result = await fn({ stopOut, restart });
  } catch (err) {
    hasPrimaryErr = true;
    primaryErr = sanitizeErrorObject(err, { extraSecrets });
    if (!stopped && runtimeDir) {
      const checkFn = opts.checkTargetStopped || ((t, rt) => canVerifyStoppedSessionTarget(t, rt, { expectedSessionId }));
      let verified = false;
      try {
        verified = Boolean(await checkFn(target, runtimeDir));
      } catch {
        verified = false;
      }
      if (verified) {
        stopped = true;
        needsVerifiedRecovery = true;
      }
    }
  }
  if (stopped && !restarted) {
    try {
      const recoveryOpts = {
        ...sharedControlOpts,
        ...(needsVerifiedRecovery ? { requireStopped: true } : {}),
      };
      controlFn('start', target, Object.keys(recoveryOpts).length > 0 ? recoveryOpts : undefined);
      restarted = true;
    } catch (restartErr) {
      const safeRestart = sanitizeErrorObject(restartErr, { extraSecrets });
      if (hasPrimaryErr) {
        const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const rMsg = safeRestart instanceof Error ? safeRestart.message : String(safeRestart);
        const combined = new Error(`${pMsg}; QA_OUTAGE_RECOVERY_FAILED (start ${target}): ${rMsg}`);
        combined.cause = primaryErr;
        throw sanitizeErrorObject(combined, { extraSecrets });
      }
      throw safeRestart;
    }
  }
  if (hasPrimaryErr) {
    throw primaryErr;
  }
  return result;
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
  const key = Buffer.from(String(secretB64).trim(), 'base64');
  const bits = key.length >= 64 ? 512 : key.length >= 48 ? 384 : 256;
  const header = toBase64Url(JSON.stringify({ alg: `HS${bits}`, typ: 'JWT' }));
  const claims = {
    ...(subject !== undefined ? { sub: String(subject) } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(role !== undefined ? { role } : {}),
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + expiresInSeconds,
  };
  const payload = toBase64Url(JSON.stringify(claims));
  const unsigned = `${header}.${payload}`;
  const signature = crypto
    .createHmac(`sha${bits}`, key)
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
