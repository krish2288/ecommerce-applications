import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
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

function sleep(ms, signal = null) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason || 'Aborted')));
  }
  return new Promise((resolve, reject) => {
    let onAbort = null;
    const timer = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason || 'Aborted')));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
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

const BOOT_MANAGED_KAFKA_FALLBACK = Object.freeze({
  '4.1.3': '4.2.2',
});

export function resolveExpectedKafkaVersion(opts = {}) {
  if (opts.expectedKafkaVersion) {
    return String(opts.expectedKafkaVersion).trim();
  }
  const backendPomPath = opts.backendPomPath ?? path.join(REPO_ROOT, 'backend', 'pom.xml');
  const readText = opts.readText ?? ((p) => fs.readFileSync(p, 'utf8'));
  const fileExists = opts.fileExists ?? fs.existsSync;

  if (!fileExists(backendPomPath)) {
    throw new Error(`KAFKA_VERSION_RESOLUTION_FAILED: Missing parent POM '${backendPomPath}'.`);
  }
  const pomXml = readText(backendPomPath);
  const directOverride = pomXml.match(/<kafka\.version>\s*([^<\s]+)\s*<\/kafka\.version>/);
  if (directOverride) {
    return directOverride[1].trim();
  }
  const parentMatch = pomXml.match(/<parent>[\s\S]*?<artifactId>\s*spring-boot-starter-parent\s*<\/artifactId>[\s\S]*?<version>\s*([^<\s]+)\s*<\/version>[\s\S]*?<\/parent>/);
  if (!parentMatch) {
    throw new Error(`KAFKA_VERSION_RESOLUTION_FAILED: Cannot locate spring-boot-starter-parent version in '${backendPomPath}'.`);
  }
  const bootVersion = parentMatch[1].trim();
  const m2Repo = opts.m2Repo ?? process.env.MAVEN_REPO_LOCAL ?? path.join(os.homedir(), '.m2', 'repository');
  const bomPomPath = path.join(m2Repo, 'org', 'springframework', 'boot', 'spring-boot-dependencies', bootVersion, `spring-boot-dependencies-${bootVersion}.pom`);
  if (fileExists(bomPomPath)) {
    const bomMatch = readText(bomPomPath).match(/<kafka\.version>\s*([^<\s]+)\s*<\/kafka\.version>/);
    if (bomMatch) {
      return bomMatch[1].trim();
    }
  }
  if (BOOT_MANAGED_KAFKA_FALLBACK[bootVersion]) {
    return BOOT_MANAGED_KAFKA_FALLBACK[bootVersion];
  }
  throw new Error(`KAFKA_VERSION_RESOLUTION_FAILED: Cannot determine <kafka.version> for Boot '${bootVersion}'.`);
}

export function sanitizeDiagnosticText(rawText, opts = {}) {
  const maxBytes = opts.maxBytes ?? 8192;
  const keepTail = Boolean(opts.keepTail);
  let text = String(rawText ?? '');
  text = text.replace(/(https?:\/\/)([^:@\s/]+(?::[^@\s/]+)?@)/gi, '$1<REDACTED>@');
  text = text.replace(/((?:proxy-)?authorization\s*:\s*)(?:bearer|basic|token|digest)?[^\r\n]*/gi, '$1<REDACTED>');
  text = text.replace(/\b(bearer\s+)[A-Za-z0-9._\-+=]+/gi, '$1<REDACTED>');
  text = text.replace(
    /([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|pwd|credential)\b\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s;|&]+)/gi,
    '$1<REDACTED>',
  );
  const candidateSecrets = new Set(opts.extraSecrets || []);
  for (const [k, v] of Object.entries(opts.envMap ?? process.env)) {
    if (typeof v === 'string' && v.length >= 6 && /PASS|SECRET|TOKEN|KEY|CREDENTIAL|AUTH/i.test(k)) {
      candidateSecrets.add(v);
    }
  }
  for (const secret of [...candidateSecrets].sort((a, b) => b.length - a.length)) {
    if (secret && text.includes(secret)) {
      text = text.split(secret).join('<REDACTED>');
    }
  }
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) {
    return text;
  }
  const marker = keepTail ? '...[truncated]\n' : '\n...[truncated]';
  const keep = Math.max(0, maxBytes - Buffer.byteLength(marker, 'utf8'));
  if (keepTail) {
    return `${marker}${buf.subarray(buf.length - keep).toString('utf8')}`;
  }
  return `${buf.subarray(0, keep).toString('utf8')}${marker}`;
}

const REQUIRED_KAFKA_ARTIFACTS = ['kafka_2.13', 'kafka-clients', 'kafka-server', 'kafka-raft'];

export function validateKafkaClasspath(rawCp, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const statFn = opts.statFile ?? (opts.fileExists ? ((p) => ({ isFile: () => Boolean(opts.fileExists(p)) })) : fs.statSync);
  const expectedVersion = resolveExpectedKafkaVersion(opts);
  const trimmed = String(rawCp || '').trim();
  if (!trimmed) {
    throw new Error('EMPTY_KAFKA_CLASSPATH: Classpath content is empty.');
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('INVALID_KAFKA_CLASSPATH_FORMAT: Classpath contains unexpected line breaks.');
  }
  const delimiter = platform === 'linux' ? ':' : path.delimiter;
  if (platform === 'linux' && trimmed.includes(';')) {
    throw new Error("INVALID_KAFKA_CLASSPATH_SEPARATOR: Expected POSIX ':' classpath delimiter, found ';'.");
  }
  const entries = trimmed.split(delimiter);
  if (entries.some((e) => !e.trim())) {
    throw new Error('INVALID_KAFKA_CLASSPATH_ENTRY: Classpath contains an empty segment.');
  }

  const kafkaFamilyVersions = new Map();
  const runtimeKafkaArtifacts = new Set();
  for (const entry of entries) {
    const isAbs = platform === 'linux' ? path.posix.isAbsolute(entry) : path.isAbsolute(entry);
    if (!isAbs) {
      throw new Error(`INVALID_KAFKA_CLASSPATH_RELATIVE: Classpath entry must be an absolute path: '${entry}'.`);
    }
    if (!entry.toLowerCase().endsWith('.jar')) {
      throw new Error(`INVALID_KAFKA_CLASSPATH_FILE: Classpath entry must be a .jar file: '${entry}'.`);
    }
    let st;
    try {
      st = statFn(entry);
    } catch {
      throw new Error(`MISSING_KAFKA_CLASSPATH_JAR: Referenced classpath file does not exist: '${entry}'.`);
    }
    if (!st || !st.isFile()) {
      throw new Error(`INVALID_KAFKA_CLASSPATH_FILE: Classpath entry exists but is not a regular file: '${entry}'.`);
    }
    const base = path.posix.basename(entry.replace(/\\/g, '/'));
    const match = base.match(/^(kafka(?:_2\.13|-[a-z-]+))-(\d+\.\d+\.\d+(?:[-.][A-Za-z0-9]+)*?)(?:-(test|tests|sources|javadoc))?\.jar$/);
    if (match) {
      const [, artifact, ver, classifier] = match;
      const seen = kafkaFamilyVersions.get(artifact) || new Set();
      seen.add(ver);
      kafkaFamilyVersions.set(artifact, seen);
      if (seen.size > 1) {
        throw new Error(`CONFLICTING_KAFKA_ARTIFACT_VERSION: Multiple versions found for '${artifact}': ${[...seen].join(', ')}.`);
      }
      if (ver !== expectedVersion) {
        throw new Error(`INCOMPATIBLE_KAFKA_VERSION: Artifact '${base}' has version '${ver}', expected exact project-managed Kafka version '${expectedVersion}'.`);
      }
      if (!classifier) {
        runtimeKafkaArtifacts.add(artifact);
      }
    }
  }

  const missingArtifacts = REQUIRED_KAFKA_ARTIFACTS.filter((a) => !runtimeKafkaArtifacts.has(a));
  if (missingArtifacts.length > 0) {
    throw new Error(`INCOMPLETE_KAFKA_CLASSPATH: Missing required Kafka ${expectedVersion} artifact(s): ${missingArtifacts.join(', ')}.`);
  }
  return {
    classpath: trimmed,
    jarCount: entries.length,
    kafkaVersion: expectedVersion,
    kafkaJar: `kafka_2.13-${expectedVersion}.jar`,
  };
}

export function resolveKafkaClasspath(runtimeParent, javaExe, opts = {}) {
  const envMap = opts.envMap ?? process.env;
  const preparedFile = String(opts.preparedCpFile || opts['kafka-cp-file'] || envMap.BREVIK_KAFKA_CP_FILE || '').trim();
  const requirePrepared = opts.requirePrepared ?? (envMap.BREVIK_REQUIRE_PREPARED_KAFKA_CP === '1' || Boolean(preparedFile));
  const fileExists = opts.fileExists ?? fs.existsSync;
  const readText = opts.readText ?? ((p) => fs.readFileSync(p, 'utf8'));
  const statFile = opts.statFile ?? fs.statSync;
  const renameFile = opts.renameFile ?? fs.renameSync;

  if (preparedFile) {
    if (!fileExists(preparedFile)) {
      throw new Error(`PREPARED_KAFKA_CP_MISSING: Prepared Kafka classpath file not found at '${preparedFile}'.`);
    }
    const stat = statFile(preparedFile);
    if (!stat.isFile()) {
      throw new Error(`PREPARED_KAFKA_CP_INVALID: Prepared Kafka classpath path '${preparedFile}' is not a regular file.`);
    }
    const validated = validateKafkaClasspath(readText(preparedFile), opts);
    return validated.classpath;
  }

  if (requirePrepared) {
    throw new Error('PREPARED_KAFKA_CP_MISSING: Prepared Kafka classpath is required (BREVIK_REQUIRE_PREPARED_KAFKA_CP=1) but no --kafka-cp-file or BREVIK_KAFKA_CP_FILE was provided.');
  }

  const cacheFile = path.join(runtimeParent, 'kafka-cp-linux-cache.txt');
  if (fileExists(cacheFile)) {
    try {
      const cached = validateKafkaClasspath(readText(cacheFile), opts);
      return cached.classpath;
    } catch (cacheErr) {
      console.warn(`Ignoring invalid/stale Kafka classpath cache '${cacheFile}': ${cacheErr instanceof Error ? cacheErr.message : String(cacheErr)}`);
    }
  }

  fs.mkdirSync(runtimeParent, { recursive: true, mode: 0o700 });
  const tmpFile = `${cacheFile}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const diagLogPath = path.join(runtimeParent, 'kafka-classpath-diagnostic.log');
  const mvnw = path.join(REPO_ROOT, 'backend', 'mvnw');
  const pom = path.join(REPO_ROOT, 'backend', 'pom.xml');
  if (!opts.runCommand && fs.existsSync(mvnw)) {
    fs.chmodSync(mvnw, 0o755);
  }
  const resolvedJava = (opts.resolveWhich ?? resolveWhich)(javaExe) || javaExe;
  const realJava = fileExists(resolvedJava) ? (opts.realpathSync ?? fs.realpathSync)(resolvedJava) : resolvedJava;
  const javaHome = process.env.JAVA_HOME || path.dirname(path.dirname(realJava));
  const mvnArgs = [
    '-f',
    pom,
    '-B',
    '-pl',
    'order-service',
    'org.apache.maven.plugins:maven-dependency-plugin:3.10.0:build-classpath',
    `-Dmdep.outputFile=${tmpFile}`,
    '-DincludeScope=test',
  ];
  const runCommand = opts.runCommand ?? ((cmd, args, execOpts) => execFileSync(cmd, args, execOpts));
  const t0 = Date.now();
  try {
    try {
      runCommand(mvnw, mvnArgs, {
        cwd: REPO_ROOT,
        env: { ...process.env, JAVA_HOME: javaHome },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: opts.timeoutMs ?? 180_000,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (err) {
      const durationMs = Date.now() - t0;
      const redactedTail = sanitizeDiagnosticText(`${err?.stdout || ''}\n${err?.stderr || ''}`, { maxBytes: 4096, keepTail: true, envMap });
      const tailLines = redactedTail
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean)
        .slice(-40);
      const header = [
        'operation=resolveKafkaClasspath',
        `command=${sanitizeDiagnosticText(`${mvnw} ${mvnArgs.join(' ')}`, { maxBytes: 1024, envMap })}`,
        `durationMs=${durationMs}`,
        `exitCode=${err?.status ?? 'null'}`,
        `signal=${err?.signal ?? 'null'}`,
        `errorCode=${err?.code ?? 'null'}`,
        `errorMessage=${sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), { maxBytes: 512, envMap })}`,
        '--- sanitized_output_tail ---',
      ].join('\n');
      const diagMaxBytes = opts.diagMaxBytes ?? 8192;
      const remainingForTail = Math.max(256, diagMaxBytes - Buffer.byteLength(`${header}\n`, 'utf8'));
      const fittedTail = sanitizeDiagnosticText(tailLines.join('\n'), { maxBytes: remainingForTail, keepTail: true, envMap });
      const boundedReport = sanitizeDiagnosticText(`${header}\n${fittedTail}\n`, { maxBytes: diagMaxBytes, envMap });
      fs.writeFileSync(diagLogPath, boundedReport, { encoding: 'utf8', mode: 0o600 });
      const safePreview = sanitizeDiagnosticText(tailLines.slice(-8).join(' | ') || 'no Maven output captured', { maxBytes: 400, keepTail: true, envMap });
      throw new Error(
        `KAFKA_CLASSPATH_RESOLUTION_FAILED: Maven classpath build failed after ${durationMs}ms (code=${err?.code ?? err?.status ?? 'unknown'}, signal=${err?.signal ?? 'none'}, diagLog='${diagLogPath}'): ${safePreview}`,
      );
    }

    const durationMs = Date.now() - t0;
    if (!fileExists(tmpFile)) {
      throw new Error(`KAFKA_CLASSPATH_RESOLUTION_FAILED: Maven completed in ${durationMs}ms without writing '${tmpFile}'.`);
    }
    const validated = validateKafkaClasspath(readText(tmpFile), opts);
    renameFile(tmpFile, cacheFile);
    return validated.classpath;
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // Never mask primary resolution or validation error
    }
  }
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

async function waitMysqlReady(port, user, password, timeoutMs = 45_000, lockSignal = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (lockSignal?.aborted) throw lockSignal.reason;
    try {
      runMysqlCmd('mysql', ['--protocol=TCP', '--host=127.0.0.1', `--port=${port}`, '-u', user, '-N', '-B', '-e', 'SELECT 1;'], password, undefined, 2500);
      return true;
    } catch {
      await sleep(500, lockSignal);
    }
  }
  throw new Error(`Timed out waiting for isolated QA MySQL readiness on 127.0.0.1:${port}`);
}

async function waitHttpHealth(url, name, pid, requireActuatorUp, timeoutMs = 85_000, lockSignal = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (lockSignal?.aborted) throw lockSignal.reason;
    if (pid > 0 && !isProcessAlive(pid)) {
      throw new Error(`Process '${name}' (PID ${pid}) exited prematurely before becoming ready.`);
    }
    try {
      const fetchSig = lockSignal ? AbortSignal.any([AbortSignal.timeout(2000), lockSignal]) : AbortSignal.timeout(2000);
      const res = await fetch(url, { signal: fetchSig });
      if (res.status >= 200 && res.status < 300) {
        if (!requireActuatorUp) return true;
        const body = await res.json();
        if (body?.status === 'UP') return true;
      }
    } catch {
      if (lockSignal?.aborted) throw lockSignal.reason;
    }
    await sleep(600, lockSignal);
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

async function ensureKafkaReadyAndTopics(javaExe, kafkaCp, runtimeDir, kafkaPort, lockSignal = null) {
  const topicHelper = path.join(runtimeDir, 'conf', 'KafkaTopicInit.java');
  if (!fs.existsSync(topicHelper)) {
    writeKafkaTopicHelper(runtimeDir);
  }
  const deadline = Date.now() + 30_000;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (lockSignal?.aborted) throw lockSignal.reason;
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
      await sleep(1000, lockSignal);
    }
  }
  throw new Error(`Failed Kafka Admin readiness/topic init on 127.0.0.1:${kafkaPort}: ${lastErr?.stderr || lastErr?.message}`);
}

async function launchKafkaProcess({ javaExe, kafkaCp, runtimeDir, kafkaPort, registry, pidFile, lockSignal = null }) {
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
      if (lockSignal?.aborted) throw lockSignal.reason;
      if (!isProcessAlive(entry.pid)) throw new Error('Kafka KRaft exited prematurely.');
      if (await isPortOpen(kafkaPort)) break;
      await sleep(400, lockSignal);
    }
    if (lockSignal?.aborted) throw lockSignal.reason;
    if (!(await isPortOpen(kafkaPort))) throw new Error(`Timed out waiting for Kafka KRaft port ${kafkaPort}.`);
    if (lockSignal?.aborted) throw lockSignal.reason;
    await ensureKafkaReadyAndTopics(javaExe, kafkaCp, runtimeDir, kafkaPort, lockSignal);
    return entry;
  } catch (err) {
    if (!lockSignal?.aborted) {
      await stopTrackedEntry(entry, null, { removeContainer: false, lockSignal }).catch(() => {});
    }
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

function signalLockHolderGroup(child, sig) {
  if (process.platform === 'linux' && child.pid > 0) {
    try {
      process.kill(-child.pid, sig);
      return true;
    } catch {
      // fall through to direct handle kill
    }
  }
  try {
    return child.kill(sig);
  } catch {
    return false;
  }
}

export async function acquireControlLock(lockPath, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  const releaseTimeoutMs = opts.releaseTimeoutMs ?? 2500;
  const useCustomSpawner = typeof opts.spawnLockCmd === 'function';
  if (process.platform !== 'linux' && !useCustomSpawner) {
    throw new Error(`CONTROL_LOCK_UNSUPPORTED: Kernel flock requires Linux (observed '${process.platform}').`);
  }

  fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const flockArgs = ['-F', '-w', String(timeoutSec), lockPath, 'sh', '-c', 'printf "LOCK_READY\\n"; exec cat >/dev/null'];
  const child = useCustomSpawner
    ? opts.spawnLockCmd('flock', flockArgs, { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform === 'linux' })
    : spawn('flock', flockArgs, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });

  // Prevent unhandled stream EPIPE / pipe errors from crashing parent
  child.stdin?.on('error', () => {});
  child.stdout?.on('error', () => {});
  child.stderr?.on('error', () => {});

  let closed = false;
  let acquired = false;
  let releasing = false;
  let lockLostError = null;
  let stderrBuf = '';
  let stdoutBuf = '';
  const lockAbort = new AbortController();

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signalLockHolderGroup(child, 'SIGKILL');
      reject(new Error(`CONTROL_LOCK_TIMEOUT: Timed out waiting for flock '${lockPath}' after ${timeoutMs}ms.`));
    }, timeoutMs + 2000);

    const onErrorBeforeAcquire = (err) => {
      clearTimeout(timer);
      if (!closed) {
        try {
          child.stdin?.end();
        } catch {
          // ignore
        }
      }
      reject(new Error(`CONTROL_LOCK_ERROR: Failed launching flock for '${lockPath}': ${err.message}`));
    };

    const onStdout = (chunk) => {
      stdoutBuf += String(chunk);
      if (!acquired && stdoutBuf.includes('LOCK_READY')) {
        acquired = true;
        clearTimeout(timer);
        child.off('error', onErrorBeforeAcquire);
        child.stdout?.off('data', onStdout);
        resolve();
      }
    };

    child.stdout?.on('data', onStdout);
    child.stderr?.on('data', (chunk) => {
      if (stderrBuf.length < 2048) stderrBuf += String(chunk);
    });
    child.once('error', onErrorBeforeAcquire);

    child.once('exit', (code, signal) => {
      closed = true;
      clearTimeout(timer);
      if (!acquired) {
        if (code === 1 && !stderrBuf.trim()) {
          reject(new Error(`CONTROL_LOCK_TIMEOUT: Contention timeout waiting for flock '${lockPath}' (${timeoutSec}s).`));
        } else {
          reject(new Error(`CONTROL_LOCK_ERROR: flock exited before lock acquisition (code=${code}, signal=${signal}): ${stderrBuf.trim()}`));
        }
        return;
      }
      if (!releasing && !lockLostError) {
        lockLostError = new Error(
          `CONTROL_LOCK_LOST: Lock-holder exited unexpectedly during critical section for '${lockPath}' (code=${code}, signal=${signal})${stderrBuf.trim() ? `: ${stderrBuf.trim()}` : ''}`,
        );
        lockAbort.abort(lockLostError);
      }
    });

    child.on('error', (err) => {
      if (acquired && !releasing && !lockLostError) {
        lockLostError = new Error(`CONTROL_LOCK_LOST: Lock-holder stream/process error for '${lockPath}': ${err.message}`);
        lockAbort.abort(lockLostError);
      }
    });
  });

  return {
    lockPath,
    signal: lockAbort.signal,
    isLocked: () => acquired && !closed && !releasing && !lockLostError,
    getLostError: () => lockLostError,
    assertHeld() {
      if (lockLostError) throw lockLostError;
      if (!acquired || closed) {
        throw new Error(`CONTROL_LOCK_LOST: Control lock '${lockPath}' is no longer active.`);
      }
    },
    async release() {
      releasing = true;
      if (closed) return;
      await new Promise((resolve, reject) => {
        let settled = false;
        let termTimer = null;
        let killTimer = null;
        let failTimer = null;

        const cleanup = () => {
          clearTimeout(termTimer);
          clearTimeout(killTimer);
          clearTimeout(failTimer);
          child.off('exit', onExit);
        };

        const onExit = () => {
          if (settled) return;
          settled = true;
          closed = true;
          cleanup();
          resolve();
        };

        child.once('exit', onExit);
        if (closed) {
          onExit();
          return;
        }
        try {
          child.stdin?.end();
        } catch {
          // fall back to signal timers
        }
        termTimer = setTimeout(() => {
          if (!closed) signalLockHolderGroup(child, 'SIGTERM');
        }, Math.min(500, Math.floor(releaseTimeoutMs / 4)));
        killTimer = setTimeout(() => {
          if (!closed) signalLockHolderGroup(child, 'SIGKILL');
        }, Math.max(600, releaseTimeoutMs - 500));
        failTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          if (closed) {
            resolve();
          } else {
            reject(new Error(`CONTROL_LOCK_RELEASE_FAILED: Lock-holder process for '${lockPath}' did not terminate within ${releaseTimeoutMs}ms.`));
          }
        }, releaseTimeoutMs);
      });
    },
  };
}

export async function withRuntimeLock(runtimeDir, fn, opts = {}) {
  const lockPath = `${runtimeDir}.control.lock`;
  const lockHandle = await acquireControlLock(lockPath, opts);
  const lockCtx = {
    lockSignal: lockHandle.signal,
    assertLockHeld: () => lockHandle.assertHeld(),
    isLocked: () => lockHandle.isLocked(),
  };
  let callbackResult;
  let primaryError = null;
  let releaseError = null;
  try {
    callbackResult = await fn(lockCtx);
    const lost = lockHandle.getLostError();
    if (lost) {
      throw lost;
    }
  } catch (err) {
    primaryError = err;
  } finally {
    try {
      await lockHandle.release();
    } catch (relErr) {
      releaseError = relErr;
    }
  }
  if (primaryError) {
    if (releaseError) {
      const msg = `${primaryError instanceof Error ? primaryError.message : String(primaryError)} [additionally lock release failed: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}]`;
      throw new Error(msg, { cause: primaryError });
    }
    throw primaryError;
  }
  const postLost = lockHandle.getLostError();
  if (postLost) throw postLost;
  if (releaseError) throw releaseError;
  return callbackResult;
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

function recordUnresolvedProcess(runtimeDir, record) {
  const unresolvedFile = path.join(runtimeDir, 'unresolved-processes.json');
  const fullRecord = { ...record, recordedAt: new Date().toISOString() };
  try {
    let list = [];
    if (fs.existsSync(unresolvedFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(unresolvedFile, 'utf8'));
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
    list.push(fullRecord);
    writeJsonAtomic(unresolvedFile, list);
    return { path: unresolvedFile, record: fullRecord, writeError: null };
  } catch (writeErr) {
    return { path: unresolvedFile, record: fullRecord, writeError: writeErr instanceof Error ? writeErr : new Error(String(writeErr)) };
  }
}

export async function spawnTrackedProcess(registry, pidFile, opts) {
  const {
    name,
    cmd,
    args,
    cwd,
    env,
    outLog,
    errLog,
    commandMatch,
    port,
    spawnFn = spawn,
    readStartTicksFn = readProcStartTimeTicks,
    isAliveFn = isProcessAlive,
    stopEntryFn = stopTrackedEntry,
    writeJsonFn = writeJsonAtomic,
  } = opts;

  if (!commandMatch || typeof commandMatch !== 'string') {
    throw new Error(`Invalid empty commandMatch for QA target '${name}'.`);
  }
  const existing = registry.find((e) => e.name === name);
  if (existing && evaluateOwnedProcessIdentity(existing, { isAlive: isAliveFn, readStartTicks: readStartTicksFn }) === 'OWNED') {
    throw new Error(`TARGET_ALREADY_RUNNING: '${name}' (PID ${existing.pid}) is still alive.`);
  }

  const runtimeDir = path.dirname(pidFile);
  const openLogFds = !opts.spawnFn;
  const outFd = openLogFds ? fs.openSync(outLog, 'a') : 'ignore';
  const errFd = openLogFds ? fs.openSync(errLog, 'a') : 'ignore';
  const child = spawnFn(cmd, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', outFd, errFd],
  });
  let exitedEarly = false;
  let earlyExitCode = null;
  let earlyExitSignal = null;
  child.once('exit', (code, signal) => {
    exitedEarly = true;
    earlyExitCode = code;
    earlyExitSignal = signal;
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
    if (openLogFds) {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
  }
  child.unref?.();

  const pid = child.pid;
  if (!pid) {
    throw new Error(`Failed to obtain PID for QA target '${name}'.`);
  }
  let startTimeTicks = null;
  for (let i = 0; i < 10; i++) {
    if (exitedEarly) break;
    startTimeTicks = readStartTicksFn(pid);
    if (startTimeTicks) break;
    await sleep(10);
  }
  if (exitedEarly) {
    throw new Error(`PROCESS_EXITED_EARLY: QA target '${name}' (PID ${pid}) exited immediately (code=${earlyExitCode}, signal=${earlyExitSignal}); check '${errLog}'.`);
  }
  if (!startTimeTicks) {
    const stillAlive = isAliveFn(pid);
    const ev = recordUnresolvedProcess(runtimeDir, {
      name,
      pid,
      port,
      commandMatch,
      aliveAtFailure: stillAlive,
      reason: 'UNVERIFIED_PID_IDENTITY',
    });
    const evNote = ev.writeError
      ? `FAILED to persist evidence '${ev.path}': ${ev.writeError.message}`
      : `Durable recovery evidence written to '${ev.path}'`;
    const err = new Error(
      `UNVERIFIED_PID_IDENTITY: Unable to capture /proc/${pid}/stat starttime for '${name}' (alive=${stillAlive}); refusing blind termination. ${evNote}.`,
    );
    err.unresolvedProcesses = [ev.record];
    throw err;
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
    writeJsonFn(pidFile, nextRegistry);
    registry.length = 0;
    registry.push(...nextRegistry);
  } catch (err) {
    const rbStatus = await stopEntryFn(entry, null, { removeContainer: false, requirePortReleased: false })
      .catch((rbErr) => `ROLLBACK_ERROR: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
    const outErr = new Error(
      `REGISTRY_PERSIST_FAILED: ${err instanceof Error ? err.message : String(err)} (cleanup status for PID ${pid}: ${rbStatus})`,
    );
    if (!SAFE_STOP_STATUSES.has(rbStatus)) {
      const ev = recordUnresolvedProcess(runtimeDir, {
        name,
        pid,
        port,
        commandMatch,
        reason: `REGISTRY_PERSIST_AND_ROLLBACK_FAILED: ${rbStatus}`,
      });
      outErr.unresolvedProcesses = [ev.record];
      if (ev.writeError) {
        outErr.message += ` [evidence write also failed: ${ev.writeError.message}]`;
      }
    }
    throw outErr;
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

export async function stopTrackedEntry(entry, envData, { removeContainer = false, requirePortReleased = true, assertLockHeld = null, lockSignal = null } = {}) {
  if (entry?.kind === 'unresolved_process') {
    return entry.reason || 'UNRESOLVED_PROCESS_IDENTITY';
  }
  assertLockHeld?.();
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
        assertLockHeld?.();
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
      assertLockHeld?.();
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
    await sleep(150, lockSignal);
  }

  assertLockHeld?.();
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

  assertLockHeld?.();
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Check exit below
  }
  const forceDeadline = Date.now() + 5000;
  while (Date.now() < forceDeadline) {
    if (!isProcessAlive(pid)) break;
    await sleep(150, lockSignal);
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
  return withRuntimeLock(runtimeDir, async (lockCtx) => {
    lockCtx.assertLockHeld();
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

    const rawKafkaCpFile = String(opts['kafka-cp-file'] ?? process.env.BREVIK_KAFKA_CP_FILE ?? '').trim();
    const resolvedKafkaCpFile = rawKafkaCpFile ? path.resolve(rawKafkaCpFile) : null;
    const kafkaCp = resolveKafkaClasspath(path.dirname(runtimeDir), javaExe, { preparedCpFile: resolvedKafkaCpFile });
    const sessionId = crypto.randomBytes(6).toString('hex');
    const tag = `${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    const containerName = `brevik-qa-mysql-${tag}`;
    const dbUser = 'root';
    const dbPass = randomSecret(12, true);
    const jwtSecret = randomSecret(48);
    const internalSecret = randomSecret(32);

    const registry = [];
    const inMemoryUnresolved = [];
    const pidFile = path.join(runtimeDir, 'pids.json');
    const envFile = path.join(runtimeDir, 'qa-env.json');
    const logsDir = path.join(runtimeDir, 'logs');
    const confDir = path.join(runtimeDir, 'conf');
    const kafkaDataDir = path.join(runtimeDir, 'kafka-data');

    let runtimeAcquired = false;
    lockCtx.assertLockHeld();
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
      fs.writeFileSync(path.join(runtimeDir, MARKER_NAME), `brevik-qa-runtime\ncreated=${new Date().toISOString()}\nsessionId=${sessionId}\n`, 'utf8');
      writeJsonAtomic(pidFile, []);

      const envData = {
        sessionId,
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
        kafkaCpFile: resolvedKafkaCpFile,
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

      lockCtx.assertLockHeld();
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

      await waitMysqlReady(mysqlPort, dbUser, dbPass, 60_000, lockCtx.lockSignal);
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

    lockCtx.assertLockHeld();
    await launchKafkaProcess({ javaExe, kafkaCp, runtimeDir, kafkaPort, registry, pidFile, lockSignal: lockCtx.lockSignal });

    // 3. Start Spring Boot microservices in tiers
    const serviceEnv = buildServiceEnv(defs, envData);
    for (const tier of [1, 2, 3]) {
      const tierEntries = Object.entries(defs).filter(([, def]) => def.tier === tier);
      const started = [];
      for (const [svc, def] of tierEntries) {
        lockCtx.assertLockHeld();
        const entry = await launchServiceProcess({ name: svc, def, runtimeDir, javaExe, serviceEnv, registry, pidFile });
        started.push({ name: svc, pid: entry.pid, port: def.port });
      }
      for (const item of started) {
        lockCtx.assertLockHeld();
        await waitHttpHealth(`http://127.0.0.1:${item.port}/actuator/health`, item.name, item.pid, true, 85_000, lockCtx.lockSignal);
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
    lockCtx.assertLockHeld();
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
    await waitHttpHealth(`http://127.0.0.1:${spaPort}/`, 'spa', spaEntry.pid, false, 15_000, lockCtx.lockSignal);
      lockCtx.assertLockHeld();
      assertLoopbackOnlyListeners(envData.expectedPorts);
      return { runtimeDir, envData };
    } catch (err) {
      if (Array.isArray(err?.unresolvedProcesses)) {
        inMemoryUnresolved.push(...err.unresolvedProcesses);
      }
      let rollbackErr = null;
      if (runtimeAcquired) {
        const preserveTarget = opts['preserve-logs-dir'] || path.join(path.dirname(runtimeDir), `preserved-logs-${Date.now()}`);
        const runOwnedRollback = async (rbCtx) => {
          const markerPath = path.join(runtimeDir, MARKER_NAME);
          if (!fs.existsSync(markerPath)) return;
          const markerBody = fs.readFileSync(markerPath, 'utf8');
          if (!markerBody.includes(`sessionId=${sessionId}`)) {
            return; // Replacement session now owns runtimeDir; leave untouched
          }
          await stopStackUnlocked(
            { 'runtime-dir': runtimeDir, 'preserve-logs-dir': preserveTarget, 'allow-unrelated-occupied-ports': false, extraUnresolved: inMemoryUnresolved },
            rbCtx,
          );
        };
        try {
          if (lockCtx.isLocked()) {
            await runOwnedRollback(lockCtx);
          } else {
            await withRuntimeLock(runtimeDir, runOwnedRollback);
          }
        } catch (stopErr) {
          rollbackErr = stopErr;
        }
      }
      if (rollbackErr) {
        const primaryMsg = err instanceof Error ? err.message : String(err);
        const stopMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
        throw new Error(`${primaryMsg}; ROLLBACK_CLEANUP_INCOMPLETE: ${stopMsg}`, { cause: err });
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

export async function stopStackUnlocked(opts, lockCtx = null) {
  const runtimeDir = path.resolve(opts['runtime-dir'] || path.join(RUNTIME_PARENT, 'active'));
  if (!fs.existsSync(runtimeDir)) {
    return 'NO_ACTIVE_SESSION';
  }
  const marker = path.join(runtimeDir, MARKER_NAME);
  if (!fs.existsSync(marker)) {
    throw new Error(`Refusing to remove '${runtimeDir}': missing ${MARKER_NAME}.`);
  }

  lockCtx?.assertLockHeld?.();
  const envPath = path.join(runtimeDir, 'qa-env.json');
  const pidFile = path.join(runtimeDir, 'pids.json');
  const unresolvedFile = path.join(runtimeDir, 'unresolved-processes.json');
  const envData = fs.existsSync(envPath) ? JSON.parse(fs.readFileSync(envPath, 'utf8')) : null;
  const entries = fs.existsSync(pidFile) ? JSON.parse(fs.readFileSync(pidFile, 'utf8')) : [];
  const isAlive = opts.isAliveFn ?? isProcessAlive;
  const diskUnresolved = fs.existsSync(unresolvedFile) ? JSON.parse(fs.readFileSync(unresolvedFile, 'utf8')) : [];
  const combinedUnresolved = [
    ...(Array.isArray(diskUnresolved) ? diskUnresolved : []),
    ...(Array.isArray(opts.extraUnresolved) ? opts.extraUnresolved : []),
  ];
  const stopEntry = opts.stopEntryFn ?? stopTrackedEntry;
  const checkPort = opts.checkPortOpen ?? (async (p) => !(await waitPortReleased(p, 2000)));
  const reversed = [...entries].reverse();
  const stopResults = [];
  const unsafe = [];

  for (const entry of reversed) {
    lockCtx?.assertLockHeld?.();
    const status = await stopEntry(entry, envData, {
      removeContainer: true,
      requirePortReleased: false,
      assertLockHeld: () => lockCtx?.assertLockHeld?.(),
      lockSignal: lockCtx?.lockSignal ?? null,
    });
    stopResults.push(`${entry.name}[${entry.pid}]=${status}`);
    if (!WHOLE_STACK_STOP_STATUSES.has(status)) {
      unsafe.push(`${entry.name}[${entry.pid}]=${status}`);
    }
  }
  for (const item of combinedUnresolved) {
    lockCtx?.assertLockHeld?.();
    const uPid = Number(item?.pid);
    if (Number.isSafeInteger(uPid) && uPid > 0 && !isAlive(uPid)) {
      stopResults.push(`${item.name}[${uPid}]=UNRESOLVED_NOW_EXITED`);
      continue;
    }
    unsafe.push(`${item.name}[${item.pid}]=${item.reason || 'UNRESOLVED_PROCESS_IDENTITY'}`);
  }

  lockCtx?.assertLockHeld?.();
  const portsToCheck = [
    ...(Array.isArray(envData?.expectedPorts) ? envData.expectedPorts : []),
    ...entries.map((e) => Number(e.port)).filter((p) => p > 0),
    ...combinedUnresolved.map((u) => Number(u.port)).filter((p) => p > 0),
  ];
  const teardown = await evaluateConsolidatedTeardown({
    unsafe,
    portsToCheck,
    checkPortOpen: checkPort,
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

  lockCtx?.assertLockHeld?.();
  fs.rmSync(runtimeDir, { recursive: true, force: true });
  return `OK (${stopResults.join(', ')})`;
}

async function stopStack(opts) {
  assertLinuxRuntime('stop');
  const runtimeDir = path.resolve(opts['runtime-dir'] || path.join(RUNTIME_PARENT, 'active'));
  return withRuntimeLock(runtimeDir, (lockCtx) => stopStackUnlocked(opts, lockCtx));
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

  return withRuntimeLock(runtimeDir, async (lockCtx) => {
    lockCtx.assertLockHeld();
    const { pidFile, envData, registry } = readRuntimeState(runtimeDir);
    const defs = getServiceDefs(Number(envData.gatewayPort));

    if (action === 'stop') {
      const entry = registry.find((e) => e.name === target);
      if (!entry) throw new Error(`TARGET_NOT_TRACKED: No active PID entry for '${target}'.`);
      lockCtx.assertLockHeld();
      const status = await stopTrackedEntry(entry, envData, {
        removeContainer: false,
        requirePortReleased: true,
        assertLockHeld: () => lockCtx.assertLockHeld(),
        lockSignal: lockCtx.lockSignal,
      });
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
      lockCtx.assertLockHeld();
      try {
        execFileSync('docker', ['start', verifiedCid], { stdio: 'ignore', timeout: 30_000 });
        await waitMysqlReady(port, envData.dbUser, envData.dbPass, 45_000, lockCtx.lockSignal);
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
      lockCtx.assertLockHeld();
      const kafkaCp = resolveKafkaClasspath(path.dirname(runtimeDir), javaExe, { preparedCpFile: envData.kafkaCpFile });
      const entry = await launchKafkaProcess({ javaExe, kafkaCp, runtimeDir, kafkaPort, registry, pidFile, lockSignal: lockCtx.lockSignal });
      const msg = `QA_CONTROL_START target=kafka pid=${entry.pid} port=${kafkaPort}`;
      if (resultFile) fs.writeFileSync(resultFile, `${msg}\n`, 'utf8');
      console.log(msg);
      return;
    }

    const def = defs[target];
    await assertPortsAvailable([def.port]);
    lockCtx.assertLockHeld();
    const serviceEnv = buildServiceEnv(defs, envData);
    const entry = await launchServiceProcess({ name: target, def, runtimeDir, javaExe, serviceEnv, registry, pidFile });
    try {
      await waitHttpHealth(`http://127.0.0.1:${def.port}/actuator/health`, target, entry.pid, true, 85_000, lockCtx.lockSignal);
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
