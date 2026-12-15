import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const RUNTIME_PARENT = path.join(REPO_ROOT, 'tests', 'qa', '.runtime');
const MARKER_NAME = '.brevik-qa-marker';
const KAFKA_CLUSTER_ID = 'EKiKzqCTThedGj5-Aa_HhQ';
const KAFKA_TOPICS = ['order-events', 'inventory-events', 'payment-events'];

const DEFAULTS = {
  mysqlPort: 3307,
  kafkaPort: 19092,
  kafkaControllerPort: 19093,
  gatewayPort: 8080,
  spaPort: 4200,
};

function getServiceDefs(gatewayPort = DEFAULTS.gatewayPort) {
  return {
    user: { port: 8081, tier: 1, heap: '112m', jar: 'backend/user-service/target/user-service-1.0.0.jar', schema: 'ecommerce_user_qa' },
    catalog: { port: 8082, tier: 1, heap: '128m', jar: 'backend/catalog-service/target/catalog-service-1.0.0.jar', schema: 'ecommerce_catalog_qa' },
    inventory: { port: 8083, tier: 1, heap: '144m', jar: 'backend/inventory-service/target/inventory-service-1.0.0.jar', schema: 'ecommerce_inventory_qa', needsKafka: true },
    notification: { port: 8086, tier: 1, heap: '128m', jar: 'backend/notification-service/target/notification-service-1.0.0.jar', schema: 'ecommerce_notification_qa', needsKafka: true },
    order: { port: 8084, tier: 2, heap: '144m', jar: 'backend/order-service/target/order-service-1.0.0.jar', schema: 'ecommerce_order_qa', needsKafka: true },
    payment: { port: 8085, tier: 2, heap: '144m', jar: 'backend/payment-service/target/payment-service-1.0.0.jar', schema: 'ecommerce_payment_qa', needsKafka: true },
    gateway: { port: gatewayPort, tier: 3, heap: '112m', jar: 'backend/gateway-service/target/gateway-service-1.0.0.jar', schema: null },
  };
}

function assertLinuxRuntime(commandName) {
  if (process.platform !== 'linux') {
    throw new Error(`linux-qa-stack.mjs '${commandName}' supports Linux QA runners only (observed '${process.platform}').`);
  }
}

function resolveMysqlBin(binName) {
  const override = process.env.BREVIK_MYSQL_BIN;
  return override ? path.join(override, binName) : binName;
}

function assertNoDuplicatePorts(portMap) {
  const seen = new Map();
  for (const [label, port] of Object.entries(portMap)) {
    const existing = seen.get(port);
    if (existing) {
      throw new Error(`DUPLICATE_PORT: Port ${port} is assigned to both '${existing}' and '${label}'.`);
    }
    seen.set(port, label);
  }
}

function parseArgs(argv) {
  const [command = '', ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith('--')) {
      opts[key] = next;
      i++;
    } else {
      opts[key] = 'true';
    }
  }
  return { command, opts };
}

function randomSecret(bytes, alphanumericOnly = false) {
  const raw = crypto.randomBytes(bytes).toString('base64');
  return alphanumericOnly ? raw.replace(/[^a-zA-Z0-9]/g, 'Q') : raw;
}

function assertIsolatedPorts(mysqlPort, otherPorts) {
  if (!Number.isSafeInteger(mysqlPort) || mysqlPort === 3306 || mysqlPort < 1024 || mysqlPort > 65535) {
    throw new Error(`ISOLATION_VIOLATION: Refusing MySQL port ${mysqlPort}. Must be 1024-65535 and never 3306.`);
  }
  for (const p of otherPorts) {
    if (p === 3306) {
      throw new Error('ISOLATION_VIOLATION: Refusing QA service port 3306 (reserved for development MySQL).');
    }
    if (!Number.isSafeInteger(p) || p < 1024 || p > 65535) {
      throw new Error(`INVALID_PORT: QA service port ${p} must be between 1024 and 65535.`);
    }
  }
}

async function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    const done = (open) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(400);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

async function assertPortsAvailable(ports) {
  const occupied = [];
  for (const port of [...new Set(ports)]) {
    if (await isPortOpen(port)) {
      occupied.push(`127.0.0.1:${port}`);
    }
  }
  if (occupied.length > 0) {
    throw new Error(`PORT_CONFLICT: Refusing to start QA stack because ports are already occupied: ${occupied.join(', ')}`);
  }
}

async function waitPortReleased(port, timeoutMs = 4000) {
  if (!port || port <= 0) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port))) return true;
    await sleep(100);
  }
  return !(await isPortOpen(port));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function readProcStartTimeTicks(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rparen = stat.lastIndexOf(')');
    if (rparen < 0) return null;
    const fields = stat.slice(rparen + 2).trim().split(/\s+/);
    // Field index 19 after comm corresponds to POSIX /proc/[pid]/stat field 22 (starttime)
    return fields[19] || null;
  } catch {
    return null;
  }
}

function readProcCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
  } catch {
    return '';
  }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function resolveJavaExe() {
  const candidates = [
    process.env.BREVIK_JAVA_EXE,
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : null,
    'java',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const out = execFileSync(candidate, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      void out;
      return candidate;
    } catch (err) {
      const combined = `${err?.stdout || ''}${err?.stderr || ''}`;
      if (combined.includes('version "17')) return candidate;
    }
  }
  return 'java';
}

function resolveKafkaClasspath(runtimeParent, javaExe) {
  const cacheFile = path.join(runtimeParent, 'kafka-cp-linux-cache.txt');
  if (fs.existsSync(cacheFile)) {
    const cached = fs.readFileSync(cacheFile, 'utf8').trim();
    if (/kafka_2\.13-[34]\.\d+/.test(cached)) {
      return cached;
    }
  }
  const tmpFile = `${cacheFile}.tmp.${process.pid}`;
  const mvnw = path.join(REPO_ROOT, 'backend', 'mvnw');
  const pom = path.join(REPO_ROOT, 'backend', 'pom.xml');
  fs.chmodSync(mvnw, 0o755);
  const resolvedJava = resolveWhich(javaExe) || javaExe;
  const realJava = fs.existsSync(resolvedJava) ? fs.realpathSync(resolvedJava) : resolvedJava;
  const javaHome = process.env.JAVA_HOME || path.dirname(path.dirname(realJava));
  execFileSync(
    mvnw,
    ['-f', pom, '-pl', 'order-service', '-q', 'dependency:build-classpath', `-Dmdep.outputFile=${tmpFile}`, '-DincludeScope=test'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, JAVA_HOME: javaHome },
      stdio: 'inherit',
      timeout: 180_000,
    },
  );
  const cp = fs.readFileSync(tmpFile, 'utf8').trim();
  fs.rmSync(tmpFile, { force: true });
  if (!/kafka_2\.13-/.test(cp)) {
    throw new Error('Resolved Maven classpath is missing kafka_2.13 broker artifacts.');
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, cp, 'utf8');
  return cp;
}

function resolveWhich(binName) {
  if (path.isAbsolute(binName)) return binName;
  try {
    return execFileSync('which', [binName], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function parseProcNetTcpListeners(procContent, isIpv6 = false) {
  const listeners = [];
  for (const rawLine of String(procContent || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('sl')) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 4 || cols[3] !== '0A') continue; // 0A == TCP_LISTEN
    const [hexIp, hexPort] = cols[1].split(':');
    if (!hexIp || !hexPort) continue;
    const port = Number.parseInt(hexPort, 16);
    if (!Number.isSafeInteger(port)) continue;
    let isLoopback = false;
    let address = hexIp;
    if (!isIpv6 && hexIp.length === 8) {
      const b = hexIp.match(/../g).reverse().map((h) => Number.parseInt(h, 16));
      address = b.join('.');
      isLoopback = b[0] === 127;
    } else if (isIpv6 && hexIp.length === 32) {
      const norm = hexIp.toUpperCase();
      isLoopback = norm === '00000000000000000000000001000000' || norm === '0000000000000000FFFF00000100007F';
      address = norm === '00000000000000000000000000000000' ? '::' : isLoopback ? '::1' : hexIp;
    }
    listeners.push({ port, address, isLoopback });
  }
  return listeners;
}

function assertLoopbackOnlyListeners(expectedPorts) {
  const listeners = [];
  for (const [file, ipv6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
    if (fs.existsSync(file)) {
      listeners.push(...parseProcNetTcpListeners(fs.readFileSync(file, 'utf8'), ipv6));
    }
  }
  const targetSet = new Set(expectedPorts.map(Number));
  const nonLoopback = listeners.filter((l) => targetSet.has(l.port) && !l.isLoopback);
  if (nonLoopback.length > 0) {
    const desc = nonLoopback.map((l) => `${l.address}:${l.port}`).join(', ');
    throw new Error(`NETWORK_ISOLATION_VIOLATION: QA ports bound on non-loopback addresses: ${desc}`);
  }
  const listeningPorts = new Set(listeners.map((l) => l.port));
  const missing = [...targetSet].filter((p) => !listeningPorts.has(p));
  if (missing.length > 0) {
    throw new Error(`LISTENER_VERIFICATION_FAILED: Expected QA loopback listeners missing on ports: ${missing.join(', ')}`);
  }
}

function buildServiceEnv(defs, cfg) {
  return {
    ...process.env,
    SERVER_ADDRESS: '127.0.0.1',
    MYSQL_HOST: '127.0.0.1',
    MYSQL_PORT: String(cfg.mysqlPort),
    MYSQL_APP_USER: cfg.dbUser,
    MYSQL_APP_PASSWORD: cfg.dbPass,
    MYSQL_USER_DB: 'ecommerce_user_qa',
    MYSQL_CATALOG_DB: 'ecommerce_catalog_qa',
    MYSQL_INVENTORY_DB: 'ecommerce_inventory_qa',
    MYSQL_ORDER_DB: 'ecommerce_order_qa',
    MYSQL_PAYMENT_DB: 'ecommerce_payment_qa',
    MYSQL_NOTIFICATION_DB: 'ecommerce_notification_qa',
    JWT_SECRET: cfg.jwtSecret,
    INTERNAL_SERVICE_SECRET: cfg.internalSecret,
    KAFKA_BOOTSTRAP_SERVERS: `127.0.0.1:${cfg.kafkaPort}`,
    OUTBOX_RETRY_DELAY_MS: '1500',
    OUTBOX_SCHEDULING_ENABLED: 'true',
    PAYMENT_SIMULATED_GATEWAY_ENABLED: 'true',
    PAYMENT_SIMULATED_DEFAULT_OUTCOME: 'SUCCEEDED',
    NOTIFICATION_SIMULATED_ENABLED: 'true',
    NOTIFICATION_SIMULATED_DEFAULT_OUTCOME: 'SENT',
    USER_SERVICE_URL: `http://127.0.0.1:${defs.user.port}`,
    CATALOG_SERVICE_URL: `http://127.0.0.1:${defs.catalog.port}`,
    INVENTORY_SERVICE_URL: `http://127.0.0.1:${defs.inventory.port}`,
    ORDER_SERVICE_URL: `http://127.0.0.1:${defs.order.port}`,
    PAYMENT_SERVICE_URL: `http://127.0.0.1:${defs.payment.port}`,
    NOTIFICATION_SERVICE_URL: `http://127.0.0.1:${defs.notification.port}`,
    USER_SERVICE_PORT: String(defs.user.port),
    CATALOG_SERVICE_PORT: String(defs.catalog.port),
    INVENTORY_SERVICE_PORT: String(defs.inventory.port),
    ORDER_SERVICE_PORT: String(defs.order.port),
    PAYMENT_SERVICE_PORT: String(defs.payment.port),
    NOTIFICATION_SERVICE_PORT: String(defs.notification.port),
    GATEWAY_SERVICE_PORT: String(cfg.gatewayPort),
    CORS_ALLOWED_ORIGINS: `http://localhost:${cfg.spaPort},http://127.0.0.1:${cfg.spaPort}`,
    GATEWAY_DOCS_PUBLIC: 'false',
  };
}

function runMysqlCmd(binName, args, password = '', input = undefined, timeout = 15_000) {
  const env = { ...process.env };
  if (password) env.MYSQL_PWD = password;
  else delete env.MYSQL_PWD;
  return execFileSync(resolveMysqlBin(binName), ['--no-defaults', ...args], {
    env,
    input,
    encoding: 'utf8',
    timeout,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

async function waitMysqlReady(port, user, password, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      runMysqlCmd('mysql', ['--protocol=TCP', '--host=127.0.0.1', `--port=${port}`, '-u', user, '-N', '-B', '-e', 'SELECT 1;'], password, undefined, 2500);
      return true;
    } catch {
      await sleep(500);
    }
  }
  throw new Error(`Timed out waiting for isolated QA MySQL readiness on 127.0.0.1:${port}`);
}

async function waitHttpHealth(url, name, pid, requireActuatorUp, timeoutMs = 85_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pid > 0 && !isProcessAlive(pid)) {
      throw new Error(`Process '${name}' (PID ${pid}) exited prematurely before becoming ready.`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status >= 200 && res.status < 300) {
        if (!requireActuatorUp) return true;
        const body = await res.json();
        if (body?.status === 'UP') return true;
      }
    } catch {
      // retry until deadline
    }
    await sleep(600);
  }
  throw new Error(`Timed out waiting ${Math.round(timeoutMs / 1000)}s for '${name}' readiness at ${url}`);
}

function writeKafkaTopicHelper(runtimeDir) {
  const javaPath = path.join(runtimeDir, 'conf', 'KafkaTopicInit.java');
  const code = `import java.util.*;
import java.util.concurrent.ExecutionException;
import org.apache.kafka.clients.admin.*;
import org.apache.kafka.common.errors.TopicExistsException;

public class KafkaTopicInit {
  public static void main(String[] args) throws Exception {
    if (args.length < 2) throw new IllegalArgumentException("Usage: KafkaTopicInit <bootstrap> <topic...>");
    Properties props = new Properties();
    props.put(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, args[0]);
    props.put(AdminClientConfig.REQUEST_TIMEOUT_MS_CONFIG, "6000");
    props.put(AdminClientConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, "8000");
    List<NewTopic> topics = new ArrayList<>();
    for (int i = 1; i < args.length; i++) {
      topics.add(new NewTopic(args[i], 1, (short) 1));
    }
    try (Admin admin = Admin.create(props)) {
      CreateTopicsResult result = admin.createTopics(topics);
      for (Map.Entry<String, org.apache.kafka.common.KafkaFuture<Void>> entry : result.values().entrySet()) {
        try {
          entry.getValue().get();
        } catch (ExecutionException ex) {
          if (!(ex.getCause() instanceof TopicExistsException)) {
            throw ex;
          }
        }
      }
      admin.describeTopics(Arrays.asList(Arrays.copyOfRange(args, 1, args.length))).allTopicNames().get();
    }
  }
}
`;
  fs.writeFileSync(javaPath, code, 'utf8');
  return javaPath;
}

async function ensureKafkaReadyAndTopics(javaExe, kafkaCp, runtimeDir, kafkaPort) {
  const topicHelper = path.join(runtimeDir, 'conf', 'KafkaTopicInit.java');
  if (!fs.existsSync(topicHelper)) {
    writeKafkaTopicHelper(runtimeDir);
  }
  const deadline = Date.now() + 30_000;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      execFileSync(javaExe, ['-cp', kafkaCp, topicHelper, `127.0.0.1:${kafkaPort}`, ...KAFKA_TOPICS], {
        cwd: runtimeDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 12_000,
      });
      return;
    } catch (err) {
      lastErr = err;
      await sleep(1000);
    }
  }
  throw new Error(`Failed Kafka Admin readiness/topic init on 127.0.0.1:${kafkaPort}: ${lastErr?.stderr || lastErr?.message}`);
}

async function launchKafkaProcess({ javaExe, kafkaCp, runtimeDir, kafkaPort, registry, pidFile }) {
  const kraftConf = path.join(runtimeDir, 'conf', 'kraft-server.properties');
  const entry = await spawnTrackedProcess(registry, pidFile, {
    name: 'kafka',
    cmd: javaExe,
    args: ['-Xms128m', '-Xmx320m', '-XX:+UseSerialGC', '-cp', kafkaCp, 'kafka.Kafka', kraftConf],
    cwd: runtimeDir,
    env: process.env,
    outLog: path.join(runtimeDir, 'logs', 'kafka.out.log'),
    errLog: path.join(runtimeDir, 'logs', 'kafka.err.log'),
    commandMatch: kraftConf,
    port: kafkaPort,
  });
  try {
    const deadline = Date.now() + 35_000;
    while (Date.now() < deadline) {
      if (!isProcessAlive(entry.pid)) throw new Error('Kafka KRaft exited prematurely.');
      if (await isPortOpen(kafkaPort)) break;
      await sleep(400);
    }
    if (!(await isPortOpen(kafkaPort))) throw new Error(`Timed out waiting for Kafka KRaft port ${kafkaPort}.`);
    await ensureKafkaReadyAndTopics(javaExe, kafkaCp, runtimeDir, kafkaPort);
    return entry;
  } catch (err) {
    await stopTrackedEntry(entry, null, { removeContainer: false }).catch(() => {});
    throw err;
  }
}

async function launchServiceProcess({ name, def, runtimeDir, javaExe, serviceEnv, registry, pidFile }) {
  const jarFull = path.join(REPO_ROOT, def.jar);
  return spawnTrackedProcess(registry, pidFile, {
    name,
    cmd: javaExe,
    args: [
      '-Xms32m',
      `-Xmx${def.heap}`,
      '-XX:+UseSerialGC',
      '-XX:TieredStopAtLevel=1',
      '-XX:ReservedCodeCacheSize=48m',
      `-Dbrevik.qa.session=${runtimeDir}`,
      '-jar',
      jarFull,
      '--spring.config.import=',
    ],
    cwd: runtimeDir,
    env: serviceEnv,
    outLog: path.join(runtimeDir, 'logs', `${name}.out.log`),
    errLog: path.join(runtimeDir, 'logs', `${name}.err.log`),
    commandMatch: runtimeDir,
    port: def.port,
  });
}

function writeJsonAtomic(filePath, data, mode = undefined) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(2).toString('hex')}`;
  const content = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmpPath, content, mode ? { encoding: 'utf8', mode } : 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function parseLockRecord(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function acquireControlLock(lockPath, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const selfPid = opts.pid ?? process.pid;
  const readers = opts.readers || {};
  const readSelfTicks = readers.readStartTicks || readProcStartTimeTicks;
  const startTimeTicks = opts.startTimeTicks ?? readSelfTicks(selfPid) ?? (process.platform === 'linux' ? '' : 'non-linux');
  const commandMatch = opts.commandMatch ?? 'linux-qa-stack.mjs';
  const nonce = crypto.randomBytes(6).toString('hex');
  const payload = JSON.stringify({ pid: selfPid, startTimeTicks, commandMatch, nonce });
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const tmpPath = `${lockPath}.tmp.${selfPid}.${crypto.randomBytes(3).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.linkSync(tmpPath, lockPath);
      return {
        lockPath,
        nonce,
        release() {
          try {
            if (fs.existsSync(lockPath)) {
              const current = parseLockRecord(fs.readFileSync(lockPath, 'utf8'));
              if (current?.nonce === nonce) {
                fs.rmSync(lockPath, { force: true });
              }
            }
          } catch {
            // ignore best-effort release
          }
        },
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        throw new Error(`CONTROL_LOCK_ERROR: Unable to acquire lock '${lockPath}': ${err?.message}`);
      }
      // Check for definitively dead lock holder (EXITED / SKIPPED_PID_REUSED) before retrying or timing out
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const holder = parseLockRecord(raw);
        if (holder && holder.pid !== selfPid) {
          const holderStatus = evaluateOwnedProcessIdentity(holder, readers);
          if (holderStatus === 'EXITED' || holderStatus === 'SKIPPED_PID_REUSED') {
            await sleep(25 + crypto.randomInt(0, 35));
            if (fs.existsSync(lockPath)) {
              const confirm = parseLockRecord(fs.readFileSync(lockPath, 'utf8'));
              if (confirm && confirm.nonce === holder.nonce && confirm.pid === holder.pid) {
                const reapPath = `${lockPath}.reap.${selfPid}.${crypto.randomBytes(3).toString('hex')}`;
                try {
                  fs.renameSync(lockPath, reapPath);
                  const reaped = parseLockRecord(fs.readFileSync(reapPath, 'utf8'));
                  if (reaped?.nonce !== holder.nonce) {
                    try {
                      if (!fs.existsSync(lockPath)) fs.linkSync(reapPath, lockPath);
                    } catch {
                      // another waiter already placed a lock
                    }
                  }
                } catch {
                  // another waiter reclaimed first
                } finally {
                  fs.rmSync(reapPath, { force: true });
                }
                continue;
              }
            }
          }
        }
      } catch {
        // lock changed state mid-read; retry
      }
      if (Date.now() >= deadline) {
        throw new Error(`CONTROL_LOCK_TIMEOUT: Unable to acquire lock '${lockPath}': lock held or contention timeout`);
      }
      await sleep(100);
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  }
}

async function withRuntimeLock(runtimeDir, fn) {
  const lockPath = `${runtimeDir}.control.lock`;
  const lockHandle = await acquireControlLock(lockPath);
  try {
    return await fn();
  } finally {
    lockHandle.release();
  }
}

export function evaluateOwnedProcessIdentity(entry, readers = {}) {
  const pid = Number(entry?.pid);
  const isAlive = readers.isAlive || isProcessAlive;
  const readStartTicks = readers.readStartTicks || readProcStartTimeTicks;
  const readCmdline = readers.readCmdline || readProcCmdline;

  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return 'SKIPPED_IDENTITY_UNVERIFIED';
  }
  if (!isAlive(pid)) {
    return 'EXITED';
  }
  const expectedTicks = typeof entry?.startTimeTicks === 'string' ? entry.startTimeTicks.trim() : '';
  const commandMatch = typeof entry?.commandMatch === 'string' ? entry.commandMatch : '';
  if (!expectedTicks || !commandMatch) {
    return 'SKIPPED_IDENTITY_UNVERIFIED';
  }
  const actualTicks = readStartTicks(pid);
  if (!actualTicks) {
    return isAlive(pid) ? 'SKIPPED_IDENTITY_UNVERIFIED' : 'EXITED';
  }
  if (actualTicks !== expectedTicks) {
    return 'SKIPPED_PID_REUSED';
  }
  const cmdline = readCmdline(pid);
  if (!cmdline) {
    return isAlive(pid) ? 'SKIPPED_IDENTITY_UNVERIFIED' : 'EXITED';
  }
  if (!cmdline.includes(commandMatch)) {
    return 'SKIPPED_COMMAND_MISMATCH';
  }
  return 'OWNED';
}

export const SAFE_STOP_STATUSES = new Set([
  'ALREADY_EXITED',
  'ALREADY_STOPPED',
  'STOPPED_GRACEFUL',
  'STOPPED_DOCKER_FALLBACK',
  'STOPPED_FORCE',
]);

export const WHOLE_STACK_STOP_STATUSES = new Set([
  ...SAFE_STOP_STATUSES,
  'SKIPPED_PID_REUSED',
]);

async function spawnTrackedProcess(registry, pidFile, { name, cmd, args, cwd, env, outLog, errLog, commandMatch, port }) {
  if (!commandMatch || typeof commandMatch !== 'string') {
    throw new Error(`Invalid empty commandMatch for QA target '${name}'.`);
  }
  const existing = registry.find((e) => e.name === name);
  if (existing && evaluateOwnedProcessIdentity(existing) === 'OWNED') {
    throw new Error(`TARGET_ALREADY_RUNNING: '${name}' (PID ${existing.pid}) is still alive.`);
  }
  const outFd = fs.openSync(outLog, 'a');
  const errFd = fs.openSync(errLog, 'a');
  const child = spawn(cmd, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', outFd, errFd],
  });
  try {
    await new Promise((resolve, reject) => {
      const onSpawn = () => {
        child.off('error', onError);
        resolve();
      };
      const onError = (err) => {
        child.off('spawn', onSpawn);
        reject(err);
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
    });
  } finally {
    fs.closeSync(outFd);
    fs.closeSync(errFd);
  }
  child.unref();

  const pid = child.pid;
  if (!pid) {
    throw new Error(`Failed to obtain PID for QA target '${name}'.`);
  }
  let startTimeTicks = null;
  for (let i = 0; i < 10; i++) {
    startTimeTicks = readProcStartTimeTicks(pid);
    if (startTimeTicks) break;
    await sleep(10);
  }
  if (!startTimeTicks) {
    throw new Error(`UNVERIFIED_PID_IDENTITY: Unable to capture /proc/${pid}/stat starttime for '${name}'.`);
  }
  const entry = {
    name,
    kind: 'process',
    pid,
    startTimeTicks,
    commandMatch,
    port,
    startedAt: new Date().toISOString(),
  };
  const nextRegistry = [...registry.filter((e) => e.name !== name), entry];
  try {
    writeJsonAtomic(pidFile, nextRegistry);
    registry.length = 0;
    registry.push(...nextRegistry);
  } catch (err) {
    await stopTrackedEntry(entry, null, { removeContainer: false, requirePortReleased: false }).catch(() => {});
    throw err;
  }
  return entry;
}

function inspectDockerContainer(container) {
  try {
    const raw = execFileSync('docker', ['inspect', '--format', '{{json .}}', container], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 8000,
    }).trim();
    return { exists: true, info: JSON.parse(raw) };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || '');
    if (/No such container|Error: No such object/i.test(msg)) {
      return { exists: false, info: null };
    }
    return { exists: null, error: msg.trim() || 'docker inspect failed' };
  }
}

export function evaluateDockerOwnership(entry, inspectResult) {
  if (inspectResult.exists === null) {
    return `STOP_ERROR: failed to inspect MySQL container ${entry?.containerId || entry?.containerName}: ${inspectResult.error}`;
  }
  if (!inspectResult.exists) {
    return 'ABSENT';
  }
  const labels = inspectResult.info?.Config?.Labels || {};
  const expectedSession = typeof entry?.sessionLabel === 'string' ? entry.sessionLabel : '';
  const expectedPort = String(entry?.port || '');
  const expectedCid = typeof entry?.containerId === 'string' ? entry.containerId.trim() : '';
  if (
    !expectedSession ||
    labels['brevik.qa.session'] !== expectedSession ||
    String(labels['brevik.qa.mysql_port']) !== expectedPort ||
    (expectedCid && inspectResult.info?.Id !== expectedCid)
  ) {
    return 'SKIPPED_CONTAINER_MISMATCH';
  }
  return inspectResult.info?.State?.Running ? 'OWNED_RUNNING' : 'OWNED_STOPPED';
}

async function stopTrackedEntry(entry, envData, { removeContainer = false, requirePortReleased = true } = {}) {
  if (entry.kind === 'docker') {
    const containerRef = entry.containerId || entry.containerName;
    if (!containerRef) return 'SKIPPED_CONTAINER_UNVERIFIED';

    const inspected = inspectDockerContainer(containerRef);
    const ownership = evaluateDockerOwnership(entry, inspected);
    if (ownership === 'ABSENT') {
      if (!removeContainer) {
        return `STOP_ERROR: missing MySQL container ${containerRef}`;
      }
      if (requirePortReleased && !(await waitPortReleased(entry.port, 5000))) {
        return `STOP_ERROR: MySQL port ${entry.port} still open after ${containerRef} absent`;
      }
      return 'ALREADY_EXITED';
    }
    if (ownership.startsWith('SKIPPED_') || ownership.startsWith('STOP_ERROR:')) {
      return ownership;
    }

    const verifiedCid = inspected.info?.Id || containerRef;
    let stopStatus = 'ALREADY_STOPPED';
    if (ownership === 'OWNED_RUNNING') {
      let mysqlShutdownOk = false;
      if (envData?.dbPass) {
        try {
          runMysqlCmd(
            'mysqladmin',
            ['--protocol=TCP', '--host=127.0.0.1', `--port=${entry.port}`, `-u${envData.dbUser || 'root'}`, 'shutdown'],
            envData.dbPass,
            undefined,
            10_000,
          );
          mysqlShutdownOk = true;
        } catch {
          mysqlShutdownOk = false;
        }
      }
      let waitedExitZero = false;
      if (mysqlShutdownOk) {
        try {
          const waitOut = execFileSync('docker', ['wait', verifiedCid], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 12_000 }).trim();
          waitedExitZero = waitOut === '0';
        } catch {
          waitedExitZero = false;
        }
      }
      const afterWait = inspectDockerContainer(verifiedCid);
      if (afterWait.exists && !afterWait.info?.State?.Running && waitedExitZero) {
        stopStatus = 'STOPPED_GRACEFUL';
      } else {
        try {
          execFileSync('docker', ['stop', '-t', '10', verifiedCid], { stdio: 'ignore', timeout: 15_000 });
        } catch {
          // Verify actual state below
        }
        const afterStop = inspectDockerContainer(verifiedCid);
        if (afterStop.exists === null) {
          return `STOP_ERROR: unable to verify MySQL container ${verifiedCid} stop state: ${afterStop.error}`;
        }
        if (afterStop.exists && afterStop.info?.State?.Running) {
          return `STOP_ERROR: MySQL container ${verifiedCid} remained running after docker stop`;
        }
        stopStatus = 'STOPPED_DOCKER_FALLBACK';
      }
    }

    if (removeContainer) {
      try {
        execFileSync('docker', ['rm', '-f', '-v', verifiedCid], { stdio: 'pipe', encoding: 'utf8', timeout: 15_000 });
      } catch (rmErr) {
        const checkAfterRm = inspectDockerContainer(verifiedCid);
        if (checkAfterRm.exists !== false) {
          const msg = rmErr?.stderr || rmErr?.message || checkAfterRm.error || 'docker rm failed';
          return `STOP_ERROR: failed to remove MySQL container ${verifiedCid}: ${String(msg).trim()}`;
        }
      }
    }
    if (requirePortReleased) {
      const released = await waitPortReleased(entry.port, 5000);
      if (!released) {
        return `STOP_ERROR: MySQL port ${entry.port} still open after stopping ${verifiedCid}`;
      }
    }
    return stopStatus;
  }

  const pid = Number(entry?.pid);
  const preStatus = evaluateOwnedProcessIdentity(entry);
  if (preStatus === 'EXITED') {
    if (!requirePortReleased) return 'ALREADY_EXITED';
    const released = await waitPortReleased(entry.port, 1000);
    return released ? 'ALREADY_EXITED' : `STOP_ERROR: port ${entry.port} still listening after PID ${pid} exited`;
  }
  if (preStatus !== 'OWNED') {
    return preStatus;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Re-check liveness below
  }

  const gracefulDeadline = Date.now() + 8000;
  while (Date.now() < gracefulDeadline) {
    if (!isProcessAlive(pid)) {
      if (!requirePortReleased || (await waitPortReleased(entry.port, 2500))) {
        return 'STOPPED_GRACEFUL';
      }
      return `STOP_ERROR: port ${entry.port} still listening after PID ${pid} exited`;
    }
    await sleep(150);
  }

  const killStatus = evaluateOwnedProcessIdentity(entry);
  if (killStatus === 'EXITED') {
    if (!requirePortReleased || (await waitPortReleased(entry.port, 2500))) {
      return 'STOPPED_GRACEFUL';
    }
    return `STOP_ERROR: port ${entry.port} still listening after PID ${pid} exited`;
  }
  if (killStatus !== 'OWNED') {
    return killStatus;
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Check exit below
  }
  const forceDeadline = Date.now() + 5000;
  while (Date.now() < forceDeadline) {
    if (!isProcessAlive(pid)) break;
    await sleep(150);
  }
  if (isProcessAlive(pid)) {
    return `STOP_ERROR: PID ${pid} (${entry.name}) refused to terminate`;
  }
  if (requirePortReleased) {
    const released = await waitPortReleased(entry.port, 2500);
    if (!released) {
      return `STOP_ERROR: port ${entry.port} still listening after stopping ${entry.name}`;
    }
  }
  return 'STOPPED_FORCE';
}

function readRuntimeState(runtimeDir) {
  const marker = path.join(runtimeDir, MARKER_NAME);
  const envPath = path.join(runtimeDir, 'qa-env.json');
  const pidFile = path.join(runtimeDir, 'pids.json');
  if (!fs.existsSync(marker) || !fs.existsSync(envPath) || !fs.existsSync(pidFile)) {
    throw new Error(`QA_SESSION_INVALID: Missing marker/env/pids inside '${runtimeDir}'. Refusing unowned action.`);
  }
  const envData = JSON.parse(fs.readFileSync(envPath, 'utf8'));
  const registry = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  assertIsolatedPorts(Number(envData.mysqlPort), [Number(envData.kafkaPort), Number(envData.gatewayPort), Number(envData.spaPort)]);
  return { envPath, pidFile, envData, registry };
}

async function startStack(opts) {
  assertLinuxRuntime('start');
  const runtimeDir = path.resolve(opts['runtime-dir'] || path.join(RUNTIME_PARENT, 'active'));
  const mysqlPort = Number(opts['mysql-port'] || DEFAULTS.mysqlPort);
  const kafkaPort = Number(opts['kafka-port'] || DEFAULTS.kafkaPort);
  const kafkaControllerPort = Number(opts['kafka-controller-port'] || DEFAULTS.kafkaControllerPort);
  const gatewayPort = Number(opts['gateway-port'] || DEFAULTS.gatewayPort);
  const spaPort = Number(opts['spa-port'] || DEFAULTS.spaPort);

  const defs = getServiceDefs(gatewayPort);
  const servicePorts = Object.values(defs).map((d) => d.port);
  assertIsolatedPorts(mysqlPort, [kafkaPort, kafkaControllerPort, spaPort, ...servicePorts]);
  assertNoDuplicatePorts({
    mysql: mysqlPort,
    kafka: kafkaPort,
    kafkaController: kafkaControllerPort,
    spa: spaPort,
    ...Object.fromEntries(Object.entries(defs).map(([k, d]) => [k, d.port])),
  });

  fs.mkdirSync(path.dirname(runtimeDir), { recursive: true, mode: 0o700 });
  return withRuntimeLock(runtimeDir, async () => {
    if (fs.existsSync(runtimeDir)) {
      throw new Error(`ACTIVE_SESSION_EXISTS: '${runtimeDir}' already exists. Run stop first.`);
    }
    await assertPortsAvailable([mysqlPort, kafkaPort, kafkaControllerPort, spaPort, ...servicePorts]);

    const javaExe = resolveJavaExe();
    for (const [name, def] of Object.entries(defs)) {
      const jarPath = path.join(REPO_ROOT, def.jar);
      if (!fs.existsSync(jarPath)) {
        throw new Error(`Missing packaged JAR for '${name}' at '${jarPath}'.`);
      }
    }
    const distRoot = path.join(REPO_ROOT, 'frontend', 'dist', 'brevik-frontend', 'browser');
    if (!fs.existsSync(path.join(distRoot, 'index.html'))) {
      throw new Error(`Missing compiled Angular dist at '${distRoot}'. Run npm run build first.`);
    }

    const kafkaCp = resolveKafkaClasspath(path.dirname(runtimeDir), javaExe);
    const tag = `${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    const containerName = `brevik-qa-mysql-${tag}`;
    const dbUser = 'root';
    const dbPass = randomSecret(12, true);
    const jwtSecret = randomSecret(48);
    const internalSecret = randomSecret(32);

    const registry = [];
    const pidFile = path.join(runtimeDir, 'pids.json');
    const envFile = path.join(runtimeDir, 'qa-env.json');
    const logsDir = path.join(runtimeDir, 'logs');
    const confDir = path.join(runtimeDir, 'conf');
    const kafkaDataDir = path.join(runtimeDir, 'kafka-data');

    let runtimeAcquired = false;
    try {
      fs.mkdirSync(runtimeDir, { recursive: false, mode: 0o700 });
      runtimeAcquired = true;
    } catch (err) {
      if (err?.code === 'EEXIST') {
        throw new Error(`ACTIVE_SESSION_EXISTS: '${runtimeDir}' already exists. Run stop first.`);
      }
      throw err;
    }

    try {
      fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(confDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(kafkaDataDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(runtimeDir, MARKER_NAME), `brevik-qa-runtime\ncreated=${new Date().toISOString()}\n`, 'utf8');
      writeJsonAtomic(pidFile, []);

      const envData = {
        dbUser,
        dbPass,
        jwtSecret,
        internalSecret,
        mysqlPort,
        kafkaPort,
        kafkaControllerPort,
        kafkaEnabled: true,
        kafkaSkipped: false,
        dbOnly: false,
        gatewayPort,
        spaPort,
        mysqlContainer: containerName,
        mysqlContainerId: null,
        expectedPorts: [mysqlPort, kafkaPort, kafkaControllerPort, spaPort, ...servicePorts],
      };
      writeJsonAtomic(envFile, envData, 0o600);

      // Register container before docker run so a failed port-bind/create still cleans up in teardown
      const mysqlEntry = {
        name: 'mysql',
        kind: 'docker',
        containerName,
        containerId: null,
        sessionLabel: runtimeDir,
        pid: 0,
        startTimeTicks: 0,
        commandMatch: containerName,
        port: mysqlPort,
        startedAt: new Date().toISOString(),
      };
      registry.push(mysqlEntry);
      writeJsonAtomic(pidFile, registry);

      // 1. Start isolated Docker MySQL 8.0 bound strictly to 127.0.0.1:mysqlPort
      const rawCid = execFileSync(
        'docker',
        [
          'run',
          '-d',
          '--name',
          containerName,
          '--label',
          `brevik.qa.session=${runtimeDir}`,
          '--label',
          `brevik.qa.mysql_port=${mysqlPort}`,
          '--publish',
          `127.0.0.1:${mysqlPort}:3306`,
          '-e',
          'MYSQL_ROOT_PASSWORD',
          '-e',
          'MYSQL_ROOT_HOST=%',
          'mysql:8.0',
          '--innodb-buffer-pool-size=48M',
          '--mysqlx=0',
        ],
        {
          env: { ...process.env, MYSQL_ROOT_PASSWORD: dbPass },
          encoding: 'utf8',
          timeout: 120_000,
        },
      ).trim();
      if (rawCid) {
        mysqlEntry.containerId = rawCid;
        envData.mysqlContainerId = rawCid;
        writeJsonAtomic(pidFile, registry);
        writeJsonAtomic(envFile, envData, 0o600);
      }

      await waitMysqlReady(mysqlPort, dbUser, dbPass, 60_000);
    const schemaSql = [
      'CREATE DATABASE IF NOT EXISTS ecommerce_user_qa;',
      'CREATE DATABASE IF NOT EXISTS ecommerce_catalog_qa;',
      'CREATE DATABASE IF NOT EXISTS ecommerce_inventory_qa;',
      'CREATE DATABASE IF NOT EXISTS ecommerce_order_qa;',
      'CREATE DATABASE IF NOT EXISTS ecommerce_payment_qa;',
      'CREATE DATABASE IF NOT EXISTS ecommerce_notification_qa;',
    ].join('\n');
    runMysqlCmd('mysql', ['--protocol=TCP', '--host=127.0.0.1', `--port=${mysqlPort}`, '-u', dbUser], dbPass, schemaSql, 15_000);

    // 2. Format and start Apache Kafka KRaft from resolved Maven test classpath
    const kraftConf = path.join(confDir, 'kraft-server.properties');
    fs.writeFileSync(
      kraftConf,
      [
        'process.roles=broker,controller',
        'node.id=1',
        `controller.quorum.voters=1@127.0.0.1:${kafkaControllerPort}`,
        `listeners=PLAINTEXT://127.0.0.1:${kafkaPort},CONTROLLER://127.0.0.1:${kafkaControllerPort}`,
        'inter.broker.listener.name=PLAINTEXT',
        `advertised.listeners=PLAINTEXT://127.0.0.1:${kafkaPort}`,
        'controller.listener.names=CONTROLLER',
        'listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT',
        'num.network.threads=2',
        'num.io.threads=2',
        `log.dirs=${kafkaDataDir}`,
        'num.partitions=1',
        'offsets.topic.replication.factor=1',
        'transaction.state.log.replication.factor=1',
        'transaction.state.log.min.isr=1',
        'log.retention.hours=1',
        'group.initial.rebalance.delay.ms=0',
        'auto.create.topics.enable=true',
        'log.cleaner.dedupe.buffer.size=16777216',
        '',
      ].join('\n'),
      'utf8',
    );
    execFileSync(javaExe, ['-cp', kafkaCp, 'kafka.tools.StorageTool', 'format', '-t', KAFKA_CLUSTER_ID, '-c', kraftConf], {
      cwd: runtimeDir,
      encoding: 'utf8',
      timeout: 30_000,
    });

    await launchKafkaProcess({ javaExe, kafkaCp, runtimeDir, kafkaPort, registry, pidFile });

    // 3. Start Spring Boot microservices in tiers
    const serviceEnv = buildServiceEnv(defs, envData);
    for (const tier of [1, 2, 3]) {
      const tierEntries = Object.entries(defs).filter(([, def]) => def.tier === tier);
      const started = [];
      for (const [svc, def] of tierEntries) {
        const entry = await launchServiceProcess({ name: svc, def, runtimeDir, javaExe, serviceEnv, registry, pidFile });
        started.push({ name: svc, pid: entry.pid, port: def.port });
      }
      for (const item of started) {
        await waitHttpHealth(`http://127.0.0.1:${item.port}/actuator/health`, item.name, item.pid, true, 85_000);
      }
    }

    // 4. Verify Flyway migrations succeeded cleanly
    for (const [, def] of Object.entries(defs)) {
      if (!def.schema) continue;
      const out = runMysqlCmd(
        'mysql',
        ['--protocol=TCP', '--host=127.0.0.1', `--port=${mysqlPort}`, '-u', dbUser, '-N', '-B', '-e', `SELECT COUNT(*) FROM ${def.schema}.flyway_schema_history WHERE success = 0;`],
        dbPass,
      ).trim();
      if (Number(out) > 0) {
        throw new Error(`Flyway migration failure recorded in ${def.schema}`);
      }
    }

    // 5. Start Angular SPA reverse proxy
    const proxyScript = path.join(REPO_ROOT, 'tests', 'qa', 'spa-proxy.mjs');
    const spaEntry = await spawnTrackedProcess(registry, pidFile, {
      name: 'spa',
      cmd: process.execPath,
      args: [proxyScript, runtimeDir],
      cwd: runtimeDir,
      env: {
        ...process.env,
        BREVIK_SPA_PORT: String(spaPort),
        BREVIK_GATEWAY_PORT: String(gatewayPort),
        BREVIK_SPA_DIST: distRoot,
      },
      outLog: path.join(logsDir, 'spa.out.log'),
      errLog: path.join(logsDir, 'spa.err.log'),
      commandMatch: proxyScript,
      port: spaPort,
    });
    await waitHttpHealth(`http://127.0.0.1:${spaPort}/`, 'spa', spaEntry.pid, false, 15_000);
      assertLoopbackOnlyListeners(envData.expectedPorts);
      return { runtimeDir, envData };
    } catch (err) {
      if (runtimeAcquired) {
        const preserveTarget = opts['preserve-logs-dir'] || path.join(path.dirname(runtimeDir), `preserved-logs-${Date.now()}`);
        await stopStackUnlocked({ 'runtime-dir': runtimeDir, 'preserve-logs-dir': preserveTarget, 'allow-unrelated-occupied-ports': true }).catch((stopErr) => {
          console.error(`Partial startup cleanup failed for '${runtimeDir}': ${stopErr instanceof Error ? stopErr.message : String(stopErr)}`);
        });
      }
      throw err;
    }
  });
}

export async function evaluateConsolidatedTeardown({ unsafe, portsToCheck, checkPortOpen, allowUnrelatedOccupiedPorts = false }) {
  const occupiedPorts = [];
  for (const port of [...new Set((portsToCheck || []).map(Number).filter((p) => p > 0))]) {
    if (await checkPortOpen(port)) {
      occupiedPorts.push(port);
    }
  }
  const hasOwnedFailures = unsafe.length > 0;
  const hasPortFailures = occupiedPorts.length > 0 && !(allowUnrelatedOccupiedPorts && !hasOwnedFailures);
  return {
    ok: !hasOwnedFailures && !hasPortFailures,
    unsafe,
    occupiedPorts,
  };
}

async function stopStackUnlocked(opts) {
  const runtimeDir = path.resolve(opts['runtime-dir'] || path.join(RUNTIME_PARENT, 'active'));
  if (!fs.existsSync(runtimeDir)) {
    return 'NO_ACTIVE_SESSION';
  }
  const marker = path.join(runtimeDir, MARKER_NAME);
  if (!fs.existsSync(marker)) {
    throw new Error(`Refusing to remove '${runtimeDir}': missing ${MARKER_NAME}.`);
  }

  const envPath = path.join(runtimeDir, 'qa-env.json');
  const pidFile = path.join(runtimeDir, 'pids.json');
  const envData = fs.existsSync(envPath) ? JSON.parse(fs.readFileSync(envPath, 'utf8')) : null;
  const entries = fs.existsSync(pidFile) ? JSON.parse(fs.readFileSync(pidFile, 'utf8')) : [];
  const reversed = [...entries].reverse();
  const stopResults = [];
  const unsafe = [];

  for (const entry of reversed) {
    const status = await stopTrackedEntry(entry, envData, { removeContainer: true, requirePortReleased: false });
    stopResults.push(`${entry.name}[${entry.pid}]=${status}`);
    if (!WHOLE_STACK_STOP_STATUSES.has(status)) {
      unsafe.push(`${entry.name}[${entry.pid}]=${status}`);
    }
  }

  const portsToCheck = [
    ...(Array.isArray(envData?.expectedPorts) ? envData.expectedPorts : []),
    ...entries.map((e) => Number(e.port)).filter((p) => p > 0),
  ];
  const teardown = await evaluateConsolidatedTeardown({
    unsafe,
    portsToCheck,
    checkPortOpen: async (p) => !(await waitPortReleased(p, 2000)),
    allowUnrelatedOccupiedPorts: Boolean(opts['allow-unrelated-occupied-ports']),
  });

  const preserveDir = opts['preserve-logs-dir'];
  const logsDir = path.join(runtimeDir, 'logs');
  if (preserveDir && fs.existsSync(logsDir)) {
    fs.mkdirSync(preserveDir, { recursive: true });
    fs.cpSync(logsDir, preserveDir, { recursive: true });
  }

  if (!teardown.ok) {
    throw new Error(
      `QA_SHUTDOWN=INCOMPLETE; UNSAFE=[${teardown.unsafe.join(', ')}]; OCCUPIED_PORTS=[${teardown.occupiedPorts.join(', ')}]; ALL=[${stopResults.join(', ')}]`,
    );
  }

  fs.rmSync(runtimeDir, { recursive: true, force: true });
  return `OK (${stopResults.join(', ')})`;
}

async function stopStack(opts) {
  assertLinuxRuntime('stop');
  const runtimeDir = path.resolve(opts['runtime-dir'] || path.join(RUNTIME_PARENT, 'active'));
  return withRuntimeLock(runtimeDir, () => stopStackUnlocked(opts));
}

async function controlTarget(opts) {
  assertLinuxRuntime('control');
  const action = opts.action;
  const target = opts.target;
  const runtimeDir = path.resolve(opts['runtime-dir'] || path.join(RUNTIME_PARENT, 'active'));
  const resultFile = opts['result-file'];
  if (!['stop', 'start'].includes(action)) throw new Error(`Invalid control action '${action}'.`);
  if (!['catalog', 'inventory', 'order', 'payment', 'notification', 'kafka', 'mysql'].includes(target)) {
    throw new Error(`Invalid control target '${target}'.`);
  }

  return withRuntimeLock(runtimeDir, async () => {
    const { pidFile, envData, registry } = readRuntimeState(runtimeDir);
    const defs = getServiceDefs(Number(envData.gatewayPort));

    if (action === 'stop') {
      const entry = registry.find((e) => e.name === target);
      if (!entry) throw new Error(`TARGET_NOT_TRACKED: No active PID entry for '${target}'.`);
      const status = await stopTrackedEntry(entry, envData, { removeContainer: false, requirePortReleased: true });
      if (!SAFE_STOP_STATUSES.has(status)) {
        throw new Error(`UNSAFE_STOP_STATUS: Stopping '${target}' returned '${status}'.`);
      }
      const msg = `QA_CONTROL_STOP target=${target} status=${status} port=${entry.port}`;
      if (resultFile) fs.writeFileSync(resultFile, `${msg}\n`, 'utf8');
      console.log(msg);
      return;
    }

    if (target === 'mysql') {
      const port = Number(envData.mysqlPort);
      const mysqlEntry = registry.find((e) => e.name === 'mysql');
      if (!mysqlEntry) throw new Error('TARGET_NOT_TRACKED: No MySQL registry entry.');
      const containerRef = mysqlEntry.containerId || mysqlEntry.containerName || envData.mysqlContainer;
      const inspected = inspectDockerContainer(containerRef);
      const ownership = evaluateDockerOwnership(mysqlEntry, inspected);
      if (ownership !== 'OWNED_STOPPED') {
        throw new Error(`MYSQL_RESTART_REFUSED: Expected stopped owned container for '${containerRef}', got '${ownership}'.`);
      }
      const verifiedCid = inspected.info?.Id || containerRef;
      if (!mysqlEntry.containerId && verifiedCid) {
        mysqlEntry.containerId = verifiedCid;
        writeJsonAtomic(pidFile, registry);
      }
      await assertPortsAvailable([port]);
      try {
        execFileSync('docker', ['start', verifiedCid], { stdio: 'ignore', timeout: 30_000 });
        await waitMysqlReady(port, envData.dbUser, envData.dbPass, 45_000);
      } catch (err) {
        await stopTrackedEntry(mysqlEntry, envData, { removeContainer: false, requirePortReleased: false }).catch(() => {});
        throw err;
      }
      const msg = `QA_CONTROL_START target=mysql pid=0 port=${port}`;
      if (resultFile) fs.writeFileSync(resultFile, `${msg}\n`, 'utf8');
      console.log(msg);
      return;
    }

    const existingTarget = registry.find((e) => e.name === target);
    if (existingTarget && evaluateOwnedProcessIdentity(existingTarget) === 'OWNED') {
      throw new Error(`TARGET_ALREADY_RUNNING: '${target}' (PID ${existingTarget.pid}) is still alive.`);
    }

    const javaExe = resolveJavaExe();
    if (target === 'kafka') {
      const kafkaPort = Number(envData.kafkaPort);
      const kafkaControllerPort = Number(envData.kafkaControllerPort || kafkaPort + 1);
      assertIsolatedPorts(Number(envData.mysqlPort), [kafkaPort, kafkaControllerPort]);
      await assertPortsAvailable([kafkaPort, kafkaControllerPort]);
      const kafkaCp = resolveKafkaClasspath(path.dirname(runtimeDir), javaExe);
      const entry = await launchKafkaProcess({ javaExe, kafkaCp, runtimeDir, kafkaPort, registry, pidFile });
      const msg = `QA_CONTROL_START target=kafka pid=${entry.pid} port=${kafkaPort}`;
      if (resultFile) fs.writeFileSync(resultFile, `${msg}\n`, 'utf8');
      console.log(msg);
      return;
    }

    const def = defs[target];
    await assertPortsAvailable([def.port]);
    const serviceEnv = buildServiceEnv(defs, envData);
    const entry = await launchServiceProcess({ name: target, def, runtimeDir, javaExe, serviceEnv, registry, pidFile });
    try {
      await waitHttpHealth(`http://127.0.0.1:${def.port}/actuator/health`, target, entry.pid, true, 85_000);
    } catch (err) {
      await stopTrackedEntry(entry, envData, { removeContainer: false, requirePortReleased: false }).catch(() => {});
      throw err;
    }
    const msg = `QA_CONTROL_START target=${target} pid=${entry.pid} port=${def.port}`;
    if (resultFile) fs.writeFileSync(resultFile, `${msg}\n`, 'utf8');
    console.log(msg);
  });
}

async function runSmokeSuite(runtimeDir, envData, suiteOutDir) {
  const spaUrl = `http://127.0.0.1:${envData.spaPort}`;
  const adminEmail = `smoke.admin.${Date.now()}@brevik.test`;
  const adminPass = `Smoke!${randomSecret(8, true)}9`;
  const regRes = await fetch(`${spaUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ firstName: 'Smoke', lastName: 'Admin', email: adminEmail, password: adminPass }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!regRes.ok) throw new Error(`Smoke admin registration failed with HTTP ${regRes.status}`);
  const regJson = await regRes.json();
  const userId = Number(regJson?.data?.userId);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error(`Invalid smoke admin userId: ${userId}`);
  runMysqlCmd(
    'mysql',
    ['--protocol=TCP', '--host=127.0.0.1', `--port=${envData.mysqlPort}`, '-u', envData.dbUser, '-e', `UPDATE ecommerce_user_qa.users SET role = 'ADMIN' WHERE id = ${userId};`],
    envData.dbPass,
  );
  const loginRes = await fetch(`${spaUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPass }),
    signal: AbortSignal.timeout(15_000),
  });
  const loginJson = await loginRes.json();
  const token = loginJson?.data?.token;
  if (!token || loginJson?.data?.role !== 'ADMIN') throw new Error('Smoke admin promotion login failed.');

  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'tests', 'qa', 'smoke-check.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, BREVIK_SPA_PORT: String(envData.spaPort), BREVIK_SMOKE_ADMIN_TOKEN: token },
    encoding: 'utf8',
    timeout: 90_000,
  });
  const jsonPath = path.join(suiteOutDir, 'smoke-results.json');
  fs.writeFileSync(jsonPath, out, 'utf8');
  const parsed = JSON.parse(out);
  if (parsed.passed !== 6 || parsed.total !== 6 || parsed.failed !== 0) {
    throw new Error(`Smoke gate failed: passed=${parsed.passed} failed=${parsed.failed} total=${parsed.total}`);
  }
  return { status: 'PASS', passed: parsed.passed, failed: parsed.failed, skipped: 0, total: parsed.total, report: jsonPath };
}

function runPlaywrightSuite(suite, runtimeDir, envData, suiteOutDir) {
  const e2eDir = path.join(REPO_ROOT, 'tests', 'e2e');
  const jsonPath = path.join(suiteOutDir, `${suite}-results.json`);
  const pwBin = path.join(e2eDir, 'node_modules', '.bin', 'playwright');
  let exitCode = 0;
  try {
    execFileSync(pwBin, ['test'], {
      cwd: e2eDir,
      env: {
        ...process.env,
        BREVIK_SPA_PORT: String(envData.spaPort),
        BREVIK_QA_RUNTIME_DIR: runtimeDir,
        BREVIK_E2E_JSON: jsonPath,
        BREVIK_PW_SUITE: suite,
      },
      stdio: 'inherit',
      timeout: 600_000,
    });
  } catch (err) {
    exitCode = err?.status || 1;
  }
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`Playwright JSON report missing at '${jsonPath}' (exit=${exitCode}).`);
  }
  const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const stats = report?.stats || {};
  const passed = Number(stats.expected || 0);
  const failed = Number(stats.unexpected || 0);
  const skipped = Number(stats.skipped || 0);
  const flaky = Number(stats.flaky || 0);
  const total = passed + failed + skipped + flaky;
  if (exitCode !== 0 || passed !== 6 || failed > 0 || skipped > 0 || flaky > 0 || total !== 6) {
    throw new Error(`Playwright ${suite} gate failed: exit=${exitCode} passed=${passed} failed=${failed} skipped=${skipped} flaky=${flaky} total=${total}`);
  }
  return { status: 'PASS', passed, failed, skipped, flaky, total, report: jsonPath };
}

async function runSuites(opts) {
  assertLinuxRuntime('run');
  const reqSuite = opts.suite || 'all';
  const suites = reqSuite === 'all' ? ['smoke', 'e2e', 'recovery', 'security'] : [reqSuite];
  for (const s of suites) {
    if (!['smoke', 'e2e', 'recovery', 'security'].includes(s)) {
      throw new Error(`Unsupported suite '${s}'.`);
    }
  }
  const reportRoot = path.resolve(opts['report-dir'] || path.join(RUNTIME_PARENT, 'ci-reports'));
  fs.mkdirSync(reportRoot, { recursive: true });
  const summary = {
    timestamp: new Date().toISOString(),
    suites: {},
    totalPassed: 0,
    totalFailed: 0,
    totalSkipped: 0,
    overallStatus: 'FAIL',
  };

  try {
    for (const suite of suites) {
      const suiteRuntimeDir = path.join(RUNTIME_PARENT, `ci-${suite}`);
      const suiteOutDir = path.join(reportRoot, suite);
      fs.mkdirSync(suiteOutDir, { recursive: true });
      const failureLogsDir = path.join(suiteOutDir, 'failure-logs');
      let acquired = false;
      let suiteFailed = false;
      let suiteErr = null;
      const t0 = Date.now();
      try {
        const { envData } = await startStack({
          ...opts,
          'runtime-dir': suiteRuntimeDir,
          'preserve-logs-dir': failureLogsDir,
        });
        acquired = true;
        const res = suite === 'smoke'
          ? await runSmokeSuite(suiteRuntimeDir, envData, suiteOutDir)
          : runPlaywrightSuite(suite, suiteRuntimeDir, envData, suiteOutDir);
        res.durationSeconds = Number(((Date.now() - t0) / 1000).toFixed(2));
        summary.suites[suite] = res;
        summary.totalPassed += res.passed;
        summary.totalFailed += res.failed;
        summary.totalSkipped += res.skipped;
      } catch (err) {
        suiteFailed = true;
        suiteErr = err;
        summary.totalFailed += 1;
        summary.suites[suite] = {
          status: 'FAIL',
          durationSeconds: Number(((Date.now() - t0) / 1000).toFixed(2)),
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        if (acquired) {
          try {
            await stopStack({
              'runtime-dir': suiteRuntimeDir,
              'preserve-logs-dir': suiteFailed ? failureLogsDir : '',
            });
          } catch (stopErr) {
            const msg = stopErr instanceof Error ? stopErr.message : String(stopErr);
            const logsDir = path.join(suiteRuntimeDir, 'logs');
            if (fs.existsSync(logsDir)) {
              fs.mkdirSync(failureLogsDir, { recursive: true });
              fs.cpSync(logsDir, failureLogsDir, { recursive: true });
            }
            summary.totalFailed += 1;
            summary.suites[suite] = {
              ...(summary.suites[suite] || {}),
              status: 'FAIL',
              cleanupError: msg,
            };
            if (!suiteErr) suiteErr = stopErr;
          }
        }
      }
      if (suiteErr) throw suiteErr;
    }

    summary.overallStatus = summary.totalPassed === suites.length * 6 && summary.totalFailed === 0 && summary.totalSkipped === 0 ? 'PASS' : 'FAIL';
  } finally {
    fs.writeFileSync(path.join(reportRoot, 'ci-qa-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  }
  console.log(JSON.stringify(summary, null, 2));
  if (summary.overallStatus !== 'PASS') {
    process.exitCode = 1;
  }
}

async function cleanupCiSessions() {
  assertLinuxRuntime('cleanup-ci');
  if (!fs.existsSync(RUNTIME_PARENT)) return;
  const dirs = fs
    .readdirSync(RUNTIME_PARENT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('ci-'));
  const failures = [];
  for (const d of dirs) {
    const rtDir = path.join(RUNTIME_PARENT, d.name);
    if (!fs.existsSync(path.join(rtDir, MARKER_NAME))) continue;
    try {
      await stopStack({ 'runtime-dir': rtDir });
    } catch (err) {
      failures.push(`${d.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`CI fallback cleanup failed: ${failures.join('; ')}`);
  }
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (command === 'start') {
    await startStack(opts);
  } else if (command === 'stop') {
    console.log(await stopStack(opts));
  } else if (command === 'control') {
    await controlTarget(opts);
  } else if (command === 'run') {
    await runSuites(opts);
  } else if (command === 'cleanup-ci') {
    await cleanupCiSessions();
  } else {
    throw new Error(`Unknown command '${command}'. Supported: start | stop | control | run | cleanup-ci`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
