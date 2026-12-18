import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, test } from 'node:test';
import util from 'node:util';
import {
  canVerifyStoppedSessionTarget,
  controlQaService,
  inspectRecoveryTargetState,
  parseControlResult,
  withQaOutage,
} from '../e2e/helpers/qa-env.mjs';
import {
  acquireControlLock,
  assertSafePathWithinDir,
  buildQaSummary,
  evaluateConsolidatedTeardown,
  evaluateDockerOwnership,
  evaluateOwnedProcessIdentity,
  inspectLinuxProcessState,
  isProcessAlive,
  parseProcNetTcpListeners,
  parseProcStat,
  resolveExpectedKafkaVersion,
  resolveKafkaClasspath,
  SAFE_STOP_STATUSES,
  sanitizeDiagnosticText,
  sanitizeErrorObject,
  spawnTrackedProcess,
  stopStackUnlocked,
  stopTrackedEntry,
  summarizePlaywrightReport,
  validateAttemptId,
  validateKafkaClasspath,
  validateRuntimeSession,
  WHOLE_STACK_STOP_STATUSES,
  withRuntimeLock,
} from './linux-qa-stack.mjs';

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-stack-test-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createTempJarFiles(baseDir, names) {
  const paths = [];
  for (const name of names) {
    const p = path.join(baseDir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'jar-placeholder', 'utf8');
    paths.push(p);
  }
  return paths;
}

function makeFakeLockChild({ readyDelayMs = 0, exitOnStdin = true, ignoreAllKills = false } = {}) {
  const ev = new EventEmitter();
  ev.pid = 0; // Never target any real host OS process group from mock tests
  ev.stdin = new PassThrough();
  ev.stdout = new PassThrough();
  ev.stderr = new PassThrough();
  let exited = false;
  ev.exitNow = (code = 0, signal = null) => {
    if (exited) return;
    exited = true;
    ev.emit('exit', code, signal);
  };
  ev.kill = (sig) => {
    if (ignoreAllKills || exited) return false;
    queueMicrotask(() => ev.exitNow(null, sig));
    return true;
  };
  if (exitOnStdin) {
    ev.stdin.on('finish', () => {
      queueMicrotask(() => ev.exitNow(0, null));
    });
  }
  if (readyDelayMs >= 0) {
    setTimeout(() => {
      if (!exited) ev.stdout.write('LOCK_READY\n');
    }, readyDelayMs).unref();
  }
  return ev;
}

describe('Platform-independent QA safety & classpath unit tests', () => {
  test('F-03: resolves authoritative project Kafka version (4.2.2) from POM/BOM and validates real temp JAR files', async () => {
    const projectKafkaVer = resolveExpectedKafkaVersion();
    assert.equal(projectKafkaVer, '4.2.2');

    await withTempDir((tmp) => {
      const realJars = createTempJarFiles(tmp, [
        `kafka_2.13-${projectKafkaVer}.jar`,
        `kafka-clients-${projectKafkaVer}.jar`,
        `kafka-server-${projectKafkaVer}.jar`,
        `kafka-raft-${projectKafkaVer}.jar`,
        'spring-kafka-4.1.3.jar',
      ]);
      const res = validateKafkaClasspath(realJars.join(path.delimiter), {
        platform: process.platform,
      });
      assert.equal(res.jarCount, 5);
      assert.equal(res.kafkaVersion, projectKafkaVer);
      assert.equal(res.kafkaJar, `kafka_2.13-${projectKafkaVer}.jar`);
    });
  });

  test('F-03: rejects mixed minor/patch versions, duplicate conflicts, stale versions, directories, missing files, relative paths, and bad delimiters', async () => {
    await withTempDir((tmp) => {
      const validJars = createTempJarFiles(tmp, [
        'kafka_2.13-4.2.2.jar',
        'kafka-clients-4.2.2.jar',
        'kafka-server-4.2.2.jar',
        'kafka-raft-4.2.2.jar',
      ]);
      const sep = process.platform === 'linux' ? ':' : path.delimiter;

      // Mixed minor (4.1.0 alongside 4.2.2)
      const [minorBad] = createTempJarFiles(tmp, ['alt/kafka-clients-4.1.0.jar']);
      assert.throws(
        () => validateKafkaClasspath([validJars[0], minorBad, validJars[2], validJars[3]].join(sep)),
        /INCOMPATIBLE_KAFKA_VERSION/,
      );

      // Mixed patch (4.2.1 alongside 4.2.2)
      const [patchBad] = createTempJarFiles(tmp, ['patch/kafka-server-4.2.1.jar']);
      assert.throws(
        () => validateKafkaClasspath([validJars[0], validJars[1], patchBad, validJars[3]].join(sep)),
        /INCOMPATIBLE_KAFKA_VERSION/,
      );

      // Conflicting duplicate artifact versions (4.2.2 + 4.1.0)
      assert.throws(
        () => validateKafkaClasspath([...validJars, minorBad].join(sep)),
        /CONFLICTING_KAFKA_ARTIFACT_VERSION/,
      );

      // Stale same-major (4.0.0) & stale 3.6.2
      const stale40 = createTempJarFiles(tmp, ['s40/kafka_2.13-4.0.0.jar', 's40/kafka-clients-4.0.0.jar', 's40/kafka-server-4.0.0.jar', 's40/kafka-raft-4.0.0.jar']);
      assert.throws(() => validateKafkaClasspath(stale40.join(sep)), /INCOMPATIBLE_KAFKA_VERSION/);
      const stale36 = createTempJarFiles(tmp, ['s36/kafka_2.13-3.6.2.jar', 's36/kafka-clients-3.6.2.jar', 's36/kafka-server-3.6.2.jar', 's36/kafka-raft-3.6.2.jar']);
      assert.throws(() => validateKafkaClasspath(stale36.join(sep)), /INCOMPATIBLE_KAFKA_VERSION/);

      // Missing required artifact (kafka-raft omitted) or classifier -sources JAR posing as broker JAR
      assert.throws(() => validateKafkaClasspath(validJars.slice(0, 3).join(sep)), /INCOMPLETE_KAFKA_CLASSPATH/);
      const [srcFake] = createTempJarFiles(tmp, ['src/kafka-raft-4.2.2-sources.jar']);
      assert.throws(
        () => validateKafkaClasspath([validJars[0], validJars[1], validJars[2], srcFake].join(sep)),
        /INCOMPLETE_KAFKA_CLASSPATH/,
      );

      // Directory masquerading as a .jar file
      const fakeJarDir = path.join(tmp, 'dir-as.jar');
      fs.mkdirSync(fakeJarDir);
      assert.throws(() => validateKafkaClasspath([...validJars, fakeJarDir].join(sep)), /INVALID_KAFKA_CLASSPATH_FILE/);

      // Nonexistent referenced JAR file
      assert.throws(
        () => validateKafkaClasspath([...validJars, path.join(tmp, 'missing.jar')].join(sep)),
        /MISSING_KAFKA_CLASSPATH_JAR/,
      );

      // Relative path
      assert.throws(() => validateKafkaClasspath('kafka_2.13-4.2.2.jar', { platform: process.platform }), /INVALID_KAFKA_CLASSPATH_RELATIVE/);

      // Windows semicolon rejected on Linux
      assert.throws(
        () => validateKafkaClasspath('/m2/kafka_2.13-4.2.2.jar;/m2/kafka-clients-4.2.2.jar', { platform: 'linux' }),
        /INVALID_KAFKA_CLASSPATH_SEPARATOR/,
      );
    });
  });

  test('F-03: prepared classpath reuse invokes zero Maven commands and fails closed when missing', async () => {
    await withTempDir((tmp) => {
      const realJars = createTempJarFiles(tmp, [
        'kafka_2.13-4.2.2.jar',
        'kafka-clients-4.2.2.jar',
        'kafka-server-4.2.2.jar',
        'kafka-raft-4.2.2.jar',
      ]);
      const cpFile = path.join(tmp, 'kafka-classpath.txt');
      fs.writeFileSync(cpFile, realJars.join(path.delimiter), 'utf8');

      let mavenCalls = 0;
      const cp = resolveKafkaClasspath(tmp, 'java', {
        preparedCpFile: cpFile,
        envMap: {},
        platform: process.platform,
        runCommand: () => {
          mavenCalls++;
          return '';
        },
      });
      assert.equal(mavenCalls, 0);
      assert.equal(cp, realJars.join(path.delimiter));

      assert.throws(
        () => resolveKafkaClasspath(tmp, 'java', { requirePrepared: true, envMap: {}, runCommand: () => { mavenCalls++; return ''; } }),
        /PREPARED_KAFKA_CP_MISSING/,
      );
      assert.equal(mavenCalls, 0);
    });
  });

  test('F-04: redacts synthetic credentials, auth headers, tokens, env secrets and enforces byte bound in diagnostic logs', async () => {
    await withTempDir((tmp) => {
      const synthUserPass = 'SynthUser:SynthSecret99@';
      const synthJwt = 'SynthJwtToken123456';
      const synthPass = 'SynthPasswordVal88';
      const synthFlagTok = 'SynthFlagTok777';
      const synthEnvVal = 'SynthEnvSecretXYZ';
      const prevEnv = process.env.BREVIK_SYNTH_TEST_SECRET;
      process.env.BREVIK_SYNTH_TEST_SECRET = synthEnvVal;

      try {
        let thrownErr = null;
        try {
          resolveKafkaClasspath(tmp, 'java', {
            requirePrepared: false,
            envMap: { BREVIK_SYNTH_TEST_SECRET: synthEnvVal },
            resolveWhich: () => '/usr/bin/java',
            diagMaxBytes: 1800,
            runCommand: () => {
              const err = new Error(`Failed transfer https://${synthUserPass}repo.example/m2 password=${synthPass}`);
              err.code = 'ETIMEDOUT';
              err.signal = 'SIGTERM';
              err.stdout = `Authorization: Bearer ${synthJwt}\n${'A'.repeat(6000)}\n[INFO] safe-diagnostic-line\n`;
              err.stderr = `[ERROR] Final-Maven-Failure -Drepo.token=${synthFlagTok} env=${synthEnvVal}\n`;
              throw err;
            },
          });
        } catch (err) {
          thrownErr = err;
        }
        assert.ok(thrownErr);
        const diagPath = path.join(tmp, 'kafka-classpath-diagnostic.log');
        assert.ok(fs.existsSync(diagPath));
        const diagBytes = fs.readFileSync(diagPath);
        const diagText = diagBytes.toString('utf8');

        assert.ok(diagBytes.length <= 1800, `Expected <= 1800 bytes, got ${diagBytes.length}`);
        for (const leaked of ['SynthSecret99', synthJwt, synthPass, synthFlagTok, synthEnvVal]) {
          assert.equal(diagText.includes(leaked), false, `Synthetic secret '${leaked}' leaked into diagnostic file`);
          assert.equal(thrownErr.message.includes(leaked), false, `Synthetic secret '${leaked}' leaked into thrown Error`);
        }
        assert.match(diagText, /operation=resolveKafkaClasspath/);
        assert.match(diagText, /errorCode=ETIMEDOUT/);
        assert.match(diagText, /Final-Maven-Failure/);
        assert.match(thrownErr.message, /KAFKA_CLASSPATH_RESOLUTION_FAILED.*ETIMEDOUT.*Final-Maven-Failure/s);
      } finally {
        if (prevEnv === undefined) delete process.env.BREVIK_SYNTH_TEST_SECRET;
        else process.env.BREVIK_SYNTH_TEST_SECRET = prevEnv;
      }
    });

    const redacted = sanitizeDiagnosticText('https://u:p@host/m2 Bearer abc.def password="xyz"', { extraSecrets: ['ExactSecret'] });
    assert.equal(redacted.includes('u:p@'), false);
    assert.equal(redacted.includes('abc.def'), false);
    assert.equal(redacted.includes('xyz'), false);
  });

  test('F-05: temporary classpath files are always cleaned up on failure while preserving existing valid cache', async () => {
    await withTempDir((tmp) => {
      const realJars = createTempJarFiles(tmp, [
        'kafka_2.13-4.2.2.jar',
        'kafka-clients-4.2.2.jar',
        'kafka-server-4.2.2.jar',
        'kafka-raft-4.2.2.jar',
      ]);
      const validCp = realJars.join(path.delimiter);
      const cacheFile = path.join(tmp, 'kafka-cp-linux-cache.txt');
      const leftoverTmp = () => fs.readdirSync(tmp).filter((f) => f.includes('.tmp.'));

      // 1) Successful cache creation cleans temporary files
      const built = resolveKafkaClasspath(tmp, 'java', {
        requirePrepared: false,
        envMap: {},
        platform: process.platform,
        resolveWhich: () => 'java',
        runCommand: (_cmd, args) => {
          const outArg = args.find((a) => a.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
          fs.writeFileSync(outArg, validCp, 'utf8');
        },
      });
      assert.equal(built, validCp);
      assert.deepEqual(leftoverTmp(), []);

      // 2) Maven failure after partial temp write removes tmp file without touching valid cache
      const corruptCacheDir = path.join(tmp, 'partial-fail');
      fs.mkdirSync(corruptCacheDir);
      assert.throws(
        () =>
          resolveKafkaClasspath(corruptCacheDir, 'java', {
            requirePrepared: false,
            envMap: {},
            resolveWhich: () => 'java',
            runCommand: (_cmd, args) => {
              const outArg = args.find((a) => a.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
              fs.writeFileSync(outArg, 'partial', 'utf8');
              throw new Error('mvn aborted');
            },
          }),
        /KAFKA_CLASSPATH_RESOLUTION_FAILED/,
      );
      assert.deepEqual(fs.readdirSync(corruptCacheDir).filter((f) => f.includes('.tmp.')), []);

      // 3) Invalid generated classpath cleanup + stale-cache untouched if rename/validation fails
      const invalidGenDir = path.join(tmp, 'invalid-gen');
      fs.mkdirSync(invalidGenDir);
      const existingCache = path.join(invalidGenDir, 'kafka-cp-linux-cache.txt');
      fs.writeFileSync(existingCache, 'stale-corrupt', 'utf8');
      assert.throws(
        () =>
          resolveKafkaClasspath(invalidGenDir, 'java', {
            requirePrepared: false,
            envMap: {},
            platform: process.platform,
            resolveWhich: () => 'java',
            runCommand: (_cmd, args) => {
              const outArg = args.find((a) => a.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
              fs.writeFileSync(outArg, 'relative/bad.jar', 'utf8');
            },
          }),
        /INVALID_KAFKA_CLASSPATH_RELATIVE/,
      );
      assert.deepEqual(fs.readdirSync(invalidGenDir).filter((f) => f.includes('.tmp.')), []);
      assert.equal(fs.readFileSync(existingCache, 'utf8'), 'stale-corrupt');

      // 4) Rename failure cleans tmp file and preserves existing valid cache
      const renameFailDir = path.join(tmp, 'rename-fail');
      fs.mkdirSync(renameFailDir);
      const preExisting = path.join(renameFailDir, 'kafka-cp-linux-cache.txt');
      fs.writeFileSync(preExisting, 'prior-content', 'utf8');
      assert.throws(
        () =>
          resolveKafkaClasspath(renameFailDir, 'java', {
            requirePrepared: false,
            envMap: {},
            platform: process.platform,
            resolveWhich: () => 'java',
            renameFile: () => {
              throw new Error('EXDEV: rename blocked');
            },
            runCommand: (_cmd, args) => {
              const outArg = args.find((a) => a.startsWith('-Dmdep.outputFile=')).slice('-Dmdep.outputFile='.length);
              fs.writeFileSync(outArg, validCp, 'utf8');
            },
          }),
        /EXDEV: rename blocked/,
      );
      assert.deepEqual(fs.readdirSync(renameFailDir).filter((f) => f.includes('.tmp.')), []);
      assert.equal(fs.readFileSync(preExisting, 'utf8'), 'prior-content');
    });
  });

  test('F-02: handles process registration, early exit, identity capture failure, rollback, and durable metadata preservation', async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'ci-proc');
      const pidFile = path.join(rtDir, 'pids.json');
      fs.mkdirSync(path.join(rtDir, 'logs'), { recursive: true });
      fs.writeFileSync(path.join(rtDir, '.brevik-qa-marker'), 'brevik-qa-runtime\n');
      fs.writeFileSync(path.join(rtDir, 'logs', 'svc.err.log'), 'sample err');
      fs.writeFileSync(pidFile, '[]');

      const fakeChild = (opts = {}) => {
        const c = new EventEmitter();
        c.pid = opts.pid ?? 8881;
        c.unref = () => {};
        queueMicrotask(() => {
          if (opts.emitSpawn !== false) c.emit('spawn');
          if (opts.immediateExit) c.emit('exit', 1, null);
        });
        return c;
      };

      // 1) Successful registration
      const reg1 = [];
      const entry = await spawnTrackedProcess(reg1, pidFile, {
        name: 'catalog',
        cmd: 'java',
        args: ['-version'],
        cwd: rtDir,
        env: {},
        errLog: path.join(rtDir, 'logs', 'svc.err.log'),
        commandMatch: rtDir,
        port: 8082,
        spawnFn: () => fakeChild({ pid: 8881 }),
        readStartTicksFn: () => '12345',
        isAliveFn: () => true,
      });
      assert.equal(entry.pid, 8881);
      assert.equal(JSON.parse(fs.readFileSync(pidFile, 'utf8')).length, 1);

      // 2) Immediate exit
      await assert.rejects(
        spawnTrackedProcess([], pidFile, {
          name: 'order',
          cmd: 'java',
          args: [],
          cwd: rtDir,
          env: {},
          errLog: path.join(rtDir, 'logs', 'svc.err.log'),
          commandMatch: rtDir,
          port: 8084,
          spawnFn: () => fakeChild({ pid: 8882, immediateExit: true }),
          readStartTicksFn: () => null,
        }),
        /PROCESS_EXITED_EARLY/,
      );

      // 3) Identity capture failure preserves unresolved-processes.json & blocks stopStackUnlocked deletion without blind kill
      let blindKillCalled = false;
      await assert.rejects(
        spawnTrackedProcess([], pidFile, {
          name: 'inventory',
          cmd: 'java',
          args: [],
          cwd: rtDir,
          env: {},
          errLog: path.join(rtDir, 'logs', 'svc.err.log'),
          commandMatch: rtDir,
          port: 8083,
          spawnFn: () => fakeChild({ pid: 8883 }),
          readStartTicksFn: () => null,
          isAliveFn: () => true,
          stopEntryFn: () => {
            blindKillCalled = true;
            return 'STOPPED_FORCE';
          },
        }),
        /UNVERIFIED_PID_IDENTITY/,
      );
      assert.equal(blindKillCalled, false);
      assert.ok(fs.existsSync(path.join(rtDir, 'unresolved-processes.json')));

      // stopStackUnlocked refuses to delete runtimeDir while unresolved PID may still be alive
      await assert.rejects(
        stopStackUnlocked({
          'runtime-dir': rtDir,
          stopEntryFn: async () => 'STOPPED_GRACEFUL',
          checkPortOpen: async () => false,
          isAliveFn: () => true,
        }),
        /QA_SHUTDOWN=INCOMPLETE.*UNVERIFIED_PID_IDENTITY/,
      );
      assert.ok(fs.existsSync(rtDir), 'runtimeDir & logs preserved on unresolved process failure');

      // stopStackUnlocked recovers cleanly if extraUnresolved is empty once unresolved PID has exited
      const okAfterExit = await stopStackUnlocked({
        'runtime-dir': rtDir,
        stopEntryFn: async () => 'STOPPED_GRACEFUL',
        checkPortOpen: async () => false,
        isAliveFn: () => false,
      });
      assert.match(okAfterExit, /^OK \(.*UNRESOLVED_NOW_EXITED/);
      assert.equal(fs.existsSync(rtDir), false);

      // Re-create rtDir for registry-write failure + in-memory extraUnresolved test
      fs.mkdirSync(path.join(rtDir, 'logs'), { recursive: true });
      fs.writeFileSync(path.join(rtDir, '.brevik-qa-marker'), 'brevik-qa-runtime\n');
      fs.writeFileSync(pidFile, '[]');
      // Verify extraUnresolved blocks runtime deletion even when on-disk unresolved file is absent
      await assert.rejects(
        stopStackUnlocked({
          'runtime-dir': rtDir,
          extraUnresolved: [{ name: 'phantom', pid: 8889, port: 8089, reason: 'UNVERIFIED_PID_IDENTITY' }],
          stopEntryFn: async () => 'STOPPED_GRACEFUL',
          checkPortOpen: async () => false,
          isAliveFn: () => true,
        }),
        /QA_SHUTDOWN=INCOMPLETE/,
      );
      assert.ok(fs.existsSync(rtDir));

      // 4) Registry write failure invokes rollback and distinguishes clean vs failed rollback
      let rbCount = 0;
      await assert.rejects(
        spawnTrackedProcess([], pidFile, {
          name: 'payment',
          cmd: 'java',
          args: [],
          cwd: rtDir,
          env: {},
          errLog: path.join(rtDir, 'logs', 'svc.err.log'),
          commandMatch: rtDir,
          port: 8085,
          spawnFn: () => fakeChild({ pid: 8884 }),
          readStartTicksFn: () => '999',
          isAliveFn: () => true,
          writeJsonFn: () => {
            throw new Error('ENOSPC');
          },
          stopEntryFn: async () => {
            rbCount++;
            return 'STOPPED_GRACEFUL';
          },
        }),
        /REGISTRY_PERSIST_FAILED.*STOPPED_GRACEFUL/,
      );
      assert.equal(rbCount, 1);
    });
  });

  test('F-01: evaluates identity reuse/mismatch and enforces lock loss cancellation & release failure propagation (fault-injected)', async () => {
    const alive = { isAlive: () => true, readStartTicks: () => '55500', readCmdline: () => 'java -Dbrevik.qa.session=/qa/ci-smoke' };
    assert.equal(evaluateOwnedProcessIdentity({ pid: 100, startTimeTicks: '55500', commandMatch: '/qa/ci-smoke' }, alive), 'OWNED');
    assert.equal(evaluateOwnedProcessIdentity({ pid: 100, startTimeTicks: '11111', commandMatch: '/qa/ci-smoke' }, alive), 'SKIPPED_PID_REUSED');
    assert.equal(evaluateOwnedProcessIdentity({ pid: 100, startTimeTicks: '55500', commandMatch: '/qa/other' }, alive), 'SKIPPED_COMMAND_MISMATCH');
    assert.equal(SAFE_STOP_STATUSES.has('SKIPPED_PID_REUSED'), false);
    assert.equal(WHOLE_STACK_STOP_STATUSES.has('SKIPPED_PID_REUSED'), true);

    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'ci-lock-mock');

      // 1) Unexpected lock-holder exit during active callback aborts lockSignal and fails withRuntimeLock
      let fakeHolder = null;
      await assert.rejects(
        withRuntimeLock(
          rtDir,
          async (ctx) => {
            assert.equal(ctx.isLocked(), true);
            fakeHolder.exitNow(1, 'SIGKILL');
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(ctx.lockSignal.aborted, true);
            ctx.assertLockHeld();
          },
          {
            spawnLockCmd: () => {
              fakeHolder = makeFakeLockChild({ readyDelayMs: 0 });
              return fakeHolder;
            },
          },
        ),
        /CONTROL_LOCK_LOST/,
      );

      // 2) Release failure when lock-holder refuses termination rejects instead of falsely succeeding
      await assert.rejects(
        withRuntimeLock(
          rtDir,
          async () => 'ok',
          {
            releaseTimeoutMs: 120,
            spawnLockCmd: () => makeFakeLockChild({ readyDelayMs: 0, exitOnStdin: false, ignoreAllKills: true }),
          },
        ),
        /CONTROL_LOCK_RELEASE_FAILED/,
      );

      // 3) Spawn failure propagates CLEAN error
      await assert.rejects(
        acquireControlLock(`${rtDir}.control.lock`, {
          spawnLockCmd: () => {
            const ev = new EventEmitter();
            ev.stdin = new PassThrough();
            ev.stdout = new PassThrough();
            ev.stderr = new PassThrough();
            queueMicrotask(() => ev.emit('error', new Error('ENOENT flock')));
            return ev;
          },
        }),
        /CONTROL_LOCK_ERROR.*ENOENT/,
      );
    });
  });

  test('Workflow isolation, Docker ownership, teardown checks & professional naming contracts hold', async () => {
    assert.equal(
      evaluateDockerOwnership(
        { containerName: 'brevik-qa-mysql-x', containerId: 'cid-1', sessionLabel: '/qa/ci-smoke', port: 3307 },
        { exists: true, info: { Id: 'cid-2', Config: { Labels: { 'brevik.qa.session': '/qa/ci-smoke', 'brevik.qa.mysql_port': '3307' } }, State: { Running: true } } },
      ),
      'SKIPPED_CONTAINER_MISMATCH',
    );
    const td = await evaluateConsolidatedTeardown({ unsafe: [], portsToCheck: [3307, 19092], checkPortOpen: async (p) => p === 19092 });
    assert.equal(td.ok, false);
    assert.deepEqual(td.occupiedPorts, [19092]);
    assert.deepEqual(
      parseProcNetTcpListeners('sl  local_address rem_address st\n 0: 0100007F:1F90 00000000:0000 0A 0 0 0 0 0 0\n', false),
      [{ port: 8080, address: '127.0.0.1', isLoopback: true }],
    );

    const repoRoot = path.resolve(import.meta.dirname, '..', '..');
    const ciYml = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    const qaYml = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'qa-and-security.yml'), 'utf8');
    assert.match(ciYml, /^name:\s*Continuous Integration$/m);
    assert.match(qaYml, /^name:\s*QA & Security Checks$/m);
    assert.match(qaYml, /maven-dependency-plugin:3\.10\.0:build-classpath/);
    assert.match(qaYml, /"-Dmdep\.outputFile=\$\{\{ github\.workspace \}\}\/reports\/live-qa\/kafka-classpath\.txt"/);
    assert.match(qaYml, /BREVIK_REQUIRE_PREPARED_KAFKA_CP:\s*'1'/);
  });
});

describe('Linux kernel flock & multiprocess integration tests', () => {
  const skipNonLinux = process.platform !== 'linux' ? 'Requires Linux kernel flock & /proc' : false;
  test('F-01 Linux: real flock enforces multiprocess exclusion, unexpected holder loss, and parent SIGKILL recovery', { skip: skipNonLinux }, async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'ci-linux-flock');
      const modUrl = new URL('./linux-qa-stack.mjs', import.meta.url).href;
      const traceFile = path.join(tmp, 'trace.log');
      const workerCode = `
        import fs from 'node:fs';
        import { withRuntimeLock } from ${JSON.stringify(modUrl)};
        const [rtDir, id, holdMs, traceFile] = process.argv.slice(1);
        await withRuntimeLock(rtDir, async (ctx) => {
          ctx.assertLockHeld();
          fs.appendFileSync(traceFile, 'ENTER:' + id + '\\n');
          await new Promise((r) => setTimeout(r, Number(holdMs)));
          ctx.assertLockHeld();
          fs.appendFileSync(traceFile, 'EXIT:' + id + '\\n');
        }, { timeoutMs: 15000 });
      `;

      const runWorker = (id, holdMs) =>
        new Promise((resolve, reject) => {
          const cp = spawn(process.execPath, ['--input-type=module', '-e', workerCode, rtDir, id, String(holdMs), traceFile], { stdio: 'inherit' });
          const timer = setTimeout(() => {
            cp.kill('SIGKILL');
            reject(new Error(`Worker ${id} exceeded deadline`));
          }, 20_000);
          cp.once('error', (e) => {
            clearTimeout(timer);
            reject(e);
          });
          cp.once('exit', (code, sig) => {
            clearTimeout(timer);
            if (code === 0) resolve({ code, sig });
            else reject(new Error(`Worker ${id} failed (code=${code}, sig=${sig})`));
          });
        });

      // 1) Real 3-worker OS flock mutual exclusion
      await Promise.all([runWorker('A', 100), runWorker('B', 100), runWorker('C', 100)]);
      const lines = fs.readFileSync(traceFile, 'utf8').trim().split(/\r?\n/);
      assert.equal(lines.length, 6);
      for (let i = 0; i < lines.length; i += 2) {
        assert.equal(lines[i].split(':')[1], lines[i + 1].split(':')[1], `Overlapping critical sections: ${lines.join(', ')}`);
      }

      // 2) Parent SIGKILL inside active critical section confirmed by signal assertion, then clean subsequent acquisition
      const victimResult = await new Promise((resolve, reject) => {
        const cp = spawn(process.execPath, ['--input-type=module', '-e', workerCode, rtDir, 'VICTIM', '8000', traceFile], { stdio: 'inherit' });
        const deadline = setTimeout(() => {
          cp.kill('SIGKILL');
          reject(new Error('VICTIM worker timed out before entering critical section'));
        }, 10_000);
        const poll = setInterval(() => {
          if (fs.existsSync(traceFile) && fs.readFileSync(traceFile, 'utf8').includes('ENTER:VICTIM')) {
            clearInterval(poll);
            cp.kill('SIGKILL');
          }
        }, 15);
        cp.once('error', (err) => {
          clearInterval(poll);
          clearTimeout(deadline);
          reject(err);
        });
        cp.once('exit', (code, signal) => {
          clearInterval(poll);
          clearTimeout(deadline);
          resolve({ code, signal });
        });
      });
      assert.equal(victimResult.signal, 'SIGKILL', 'Expected confirmed SIGKILL termination on victim process');

      // 3) Subsequent acquisition succeeds promptly after SIGKILL kernel fd closure
      await runWorker('SURVIVOR', 25);
      assert.ok(fs.readFileSync(traceFile, 'utf8').includes('EXIT:SURVIVOR'));
    });
  });

  test('F-01 Linux: real flock contention timeout and unexpected holder termination propagate errors cleanly', { skip: skipNonLinux }, async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'ci-linux-loss');
      const lockPath = `${rtDir}.control.lock`;

      // Contention timeout while active holder sleeps
      const holder = await acquireControlLock(lockPath, { timeoutMs: 5000 });
      try {
        await assert.rejects(acquireControlLock(lockPath, { timeoutMs: 1000 }), /CONTROL_LOCK_TIMEOUT/);
      } finally {
        await holder.release();
      }

      // Unexpected lock-holder termination during active withRuntimeLock callback aborts lockSignal, frees lock immediately, & rejects
      let holderChild = null;
      await assert.rejects(
        withRuntimeLock(
          rtDir,
          async (ctx) => {
            assert.equal(ctx.isLocked(), true);
            process.kill(holderChild.pid, 'SIGKILL');
            await new Promise((r) => setTimeout(r, 150));
            // Verify a second caller can acquire the lock immediately before this callback unwinds (--no-fork guarantee)
            const secondLock = await acquireControlLock(lockPath, { timeoutMs: 2000 });
            await secondLock.release();
            ctx.assertLockHeld();
          },
          {
            timeoutMs: 5000,
            spawnLockCmd: (cmd, args, opts) => {
              holderChild = spawn(cmd, args, opts);
              return holderChild;
            },
          },
        ),
        /CONTROL_LOCK_LOST/,
      );
    });
  });
});

function makeSyntheticStat(pid, comm, state, ppid, startTimeTicks) {
  // POSIX /proc/[pid]/stat has 20 space-separated fields from state(3) through starttime(22)
  const middle = Array(17).fill('0').join(' ');
  return `${pid} (${comm}) ${state} ${ppid} ${middle} ${startTimeTicks} 0`;
}

describe('Phase 11.2 Step 2.3 — Linux Zombie Lifecycle, Control Diagnostics & Accurate Suite Accounting', () => {
  const skipNonLinux = process.platform !== 'linux' ? 'Requires Linux /proc & signal lifecycle' : false;
  test('parseProcStat & inspectLinuxProcessState distinguish zombie/dead tasks from running processes', () => {
    const zombieStat = makeSyntheticStat(4242, 'java (kafka worker)', 'Z', 1000, '987654');
    const parsed = parseProcStat(zombieStat);
    assert.deepEqual(parsed, {
      state: 'Z',
      ppid: 1000,
      startTimeTicks: '987654',
      isTerminatedState: true,
    });

    const zombieInfo = inspectLinuxProcessState(4242, {
      readStat: () => zombieStat,
      signalAlive: () => true,
    });
    assert.equal(zombieInfo.exists, true);
    assert.equal(zombieInfo.isZombie, true);
    assert.equal(zombieInfo.isTerminated, true);
    assert.equal(zombieInfo.alive, false);
    assert.equal(isProcessAlive(4242, { readStat: () => zombieStat, signalAlive: () => true }), false);

    const runningStat = makeSyntheticStat(4243, 'java', 'S', 1000, '987655');
    const runningInfo = inspectLinuxProcessState(4243, {
      readStat: () => runningStat,
      signalAlive: () => true,
    });
    assert.equal(runningInfo.isZombie, false);
    assert.equal(runningInfo.isTerminated, false);
    assert.equal(runningInfo.alive, true);
    assert.equal(isProcessAlive(4243, { readStat: () => runningStat }), true);

    const deadInfo = inspectLinuxProcessState(4244, {
      readStat: () => null,
      signalAlive: () => {
        const err = new Error('ESRCH');
        err.code = 'ESRCH';
        return { alive: false, absent: true, state: 'MISSING' };
      },
    });
    assert.equal(deadInfo.exists, false);
    assert.equal(deadInfo.alive, false);

    // EPERM fallback when /proc cannot be read must remain fail-closed (never report MISSING)
    const epermInfo = inspectLinuxProcessState(4245, {
      readStat: () => null,
      signalAlive: () => ({ alive: true, absent: false, state: 'EPERM' }),
    });
    assert.equal(epermInfo.exists, true);
    assert.equal(epermInfo.alive, true);
    assert.equal(epermInfo.state, 'EPERM');
  });

  test('evaluateOwnedProcessIdentity treats owned zombie with empty cmdline as EXITED while still catching PID reuse and live unverified tasks', () => {
    const entry = { pid: 7777, startTimeTicks: '55500', commandMatch: '/qa/ci-recovery' };

    const zombieMatch = evaluateOwnedProcessIdentity(entry, {
      readStat: () => makeSyntheticStat(7777, 'java', 'Z', 900, '55500'),
      readCmdline: () => '',
    });
    assert.equal(zombieMatch, 'EXITED');

    // Race between first stat read (S) and empty cmdline read (now Z) refreshes state and returns EXITED
    let readCount = 0;
    const raceToZombie = evaluateOwnedProcessIdentity(entry, {
      readStat: () => {
        readCount += 1;
        return makeSyntheticStat(7777, 'java', readCount === 1 ? 'S' : 'Z', 900, '55500');
      },
      readCmdline: () => '',
    });
    assert.equal(raceToZombie, 'EXITED');
    assert.equal(readCount, 2);

    const zombieReusedPid = evaluateOwnedProcessIdentity(entry, {
      readStat: () => makeSyntheticStat(7777, 'python3', 'Z', 900, '99999'),
      readCmdline: () => '',
    });
    assert.equal(zombieReusedPid, 'SKIPPED_PID_REUSED');

    const liveMissingCmdline = evaluateOwnedProcessIdentity(entry, {
      readStat: () => makeSyntheticStat(7777, 'java', 'S', 900, '55500'),
      readCmdline: () => '',
    });
    assert.equal(liveMissingCmdline, 'SKIPPED_IDENTITY_UNVERIFIED');
  });

  test('stopTrackedEntry enforces port release on zombies, handles SIGTERM-to-zombie transition, and supports idempotent repeat stop', async () => {
    const baseEntry = { name: 'kafka', kind: 'process', pid: 8888, port: 19092, startTimeTicks: '12345', commandMatch: '/qa/kraft' };

    // 1) Zombie + released port -> ALREADY_EXITED
    const exitedOk = await stopTrackedEntry(baseEntry, null, {
      requirePortReleased: true,
      evalIdentityFn: () => evaluateOwnedProcessIdentity(baseEntry, {
        readStat: () => makeSyntheticStat(8888, 'java', 'Z', 500, '12345'),
        readCmdline: () => '',
        signalAlive: () => true,
      }),
      waitPortReleasedFn: async () => true,
    });
    assert.equal(exitedOk, 'ALREADY_EXITED');

    // 2) Zombie + lingering port listener -> fail-closed STOP_ERROR
    const exitedPortBusy = await stopTrackedEntry(baseEntry, null, {
      requirePortReleased: true,
      evalIdentityFn: () => evaluateOwnedProcessIdentity(baseEntry, {
        readStat: () => makeSyntheticStat(8888, 'java', 'Z', 500, '12345'),
        readCmdline: () => '',
        signalAlive: () => true,
      }),
      waitPortReleasedFn: async () => false,
    });
    assert.match(exitedPortBusy, /^STOP_ERROR: port 19092 still listening/);

    // 3) Live service receives SIGTERM -> transitions to zombie -> STOPPED_GRACEFUL; repeat -> ALREADY_EXITED
    let zombieNow = false;
    const readers = {
      readStat: () => makeSyntheticStat(8888, 'java', zombieNow ? 'Z' : 'S', 500, '12345'),
      readCmdline: () => (zombieNow ? '' : 'java -cp ... /qa/kraft'),
      signalAlive: () => true,
    };
    const stoppedGraceful = await stopTrackedEntry(baseEntry, null, {
      requirePortReleased: true,
      evalIdentityFn: (e) => evaluateOwnedProcessIdentity(e, readers),
      isAliveFn: (p) => isProcessAlive(p, readers),
      waitPortReleasedFn: async () => true,
      killFn: () => {
        zombieNow = true;
      },
    });
    assert.equal(stoppedGraceful, 'STOPPED_GRACEFUL');

    const repeatStop = await stopTrackedEntry(baseEntry, null, {
      requirePortReleased: true,
      evalIdentityFn: (e) => evaluateOwnedProcessIdentity(e, readers),
      waitPortReleasedFn: async () => true,
    });
    assert.equal(repeatStop, 'ALREADY_EXITED');
  });

  test('summarizePlaywrightReport & buildQaSummary accurately separate failed, explicitly skipped, serial notExecuted, and unstarted suites', () => {
    const recoveryReport = {
      stats: { expected: 0, unexpected: 2, skipped: 4, flaky: 0 },
      suites: [
        {
          specs: [
            { tests: [{ status: 'unexpected', annotations: [], results: [{ status: 'failed' }] }] },
            { tests: [{ status: 'skipped', annotations: [] }] },
            { tests: [{ status: 'skipped', annotations: [] }] },
          ],
        },
        {
          specs: [
            { tests: [{ status: 'unexpected', annotations: [], results: [{ status: 'failed' }] }] },
            { tests: [{ status: 'skipped', annotations: [] }] },
            { tests: [{ status: 'skipped', annotations: [] }] },
          ],
        },
      ],
    };
    const recMetrics = summarizePlaywrightReport(recoveryReport, 6);
    assert.equal(recMetrics.status, 'FAIL');
    assert.equal(recMetrics.passed, 0);
    assert.equal(recMetrics.failed, 2);
    assert.equal(recMetrics.skipped, 0);
    assert.equal(recMetrics.notExecuted, 4);
    assert.equal(recMetrics.infraFailed, 0);

    // Playwright test.fail() sets status='expected' even when finalResult.status==='failed' -> must fail gate!
    const expectedFailReport = {
      suites: [
        {
          specs: [
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [{ type: 'fail' }], results: [{ status: 'failed' }] }] },
          ],
        },
      ],
    };
    const expectedFailMetrics = summarizePlaywrightReport(expectedFailReport, 6);
    assert.equal(expectedFailMetrics.status, 'FAIL');
    assert.equal(expectedFailMetrics.passed, 5);
    assert.equal(expectedFailMetrics.failed, 1);

    // Stats-only report without per-test results cannot certify PASS
    const statsOnlyMetrics = summarizePlaywrightReport({ stats: { expected: 6, unexpected: 0, skipped: 0, flaky: 0 } }, 6);
    assert.equal(statsOnlyMetrics.status, 'FAIL');
    assert.equal(statsOnlyMetrics.infraFailed, 1);

    // Explicit test.skip() stays counted as skipped (and still fails the strict 6/6 gate)
    const explicitSkipReport = {
      suites: [
        {
          specs: [
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', annotations: [], results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'skipped', annotations: [{ type: 'skip', description: 'intentional' }] }] },
          ],
        },
      ],
    };
    const skipMetrics = summarizePlaywrightReport(explicitSkipReport, 6);
    assert.equal(skipMetrics.status, 'FAIL');
    assert.equal(skipMetrics.passed, 5);
    assert.equal(skipMetrics.skipped, 1);
    assert.equal(skipMetrics.notExecuted, 0);

    // Reproduce Run 49687893059 multi-suite accounting: smoke 6/6, e2e 6/6, recovery failed 2 / notExecuted 4, security unstarted
    const summary = buildQaSummary(['smoke', 'e2e', 'recovery', 'security'], {
      smoke: { status: 'PASS', passed: 6, failed: 0, skipped: 0, notExecuted: 0, flaky: 0, infraFailed: 0, total: 6 },
      e2e: { status: 'PASS', passed: 6, failed: 0, skipped: 0, notExecuted: 0, flaky: 0, infraFailed: 0, total: 6 },
      recovery: { ...recMetrics, status: 'FAIL', error: 'stop failed' },
    });
    assert.equal(summary.overallStatus, 'FAIL');
    assert.equal(summary.totalPassed, 12);
    assert.equal(summary.totalFailed, 2);
    assert.equal(summary.totalSkipped, 0);
    assert.equal(summary.totalNotExecuted, 10);
    assert.equal(summary.totalExpected, 24);
    assert.equal(summary.suites.security.status, 'NOT_STARTED');
    assert.equal(summary.suites.security.notExecuted, 6);

    // Unknown or missing test status record triggers infraFailed instead of silent acceptance
    const unknownRecord = summarizePlaywrightReport({
      suites: [
        {
          specs: [
            { tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'expected', results: [{ status: 'passed' }] }] },
            { tests: [{ status: 'weird_unknown' }] },
          ],
        },
      ],
    }, 6);
    assert.equal(unknownRecord.status, 'FAIL');
    assert.equal(unknownRecord.infraFailed, 1);

    // Malformed report triggers infraFailed
    const broken = summarizePlaywrightReport(null, 6);
    assert.equal(broken.valid, false);
    assert.equal(broken.infraFailed, 1);
    assert.equal(broken.notExecuted, 6);
  });

  test('qa-env controlQaService & withQaOutage expose redacted diagnostics, reject stale results, and avoid masking primary errors', async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'rt');
      fs.mkdirSync(path.join(rtDir, 'logs'), { recursive: true });
      const resultFile = path.join(rtDir, 'logs', 'control-result-stop-kafka-att01.txt');

      // 1) Mismatched result header fails validation cleanly
      assert.throws(
        () => controlQaService('stop', 'kafka', {
          runtimeDir: rtDir,
          resultFile,
          attemptId: 'att01',
          platform: 'linux',
          execFn: () => {
            fs.writeFileSync(resultFile, 'QA_CONTROL_START target=inventory pid=123 port=8083 attempt=att01\n', 'utf8');
          },
        }),
        /result header mismatch/i,
      );

      // 2) Current attempt diagnostic surfaces sanitized stderr & diag JSON without retaining raw cause/stderr/secrets
      const attemptDiagPath = path.join(rtDir, 'logs', 'control-stop-kafka-att02.diag.json');
      assert.throws(
        () => controlQaService('stop', 'kafka', {
          runtimeDir: rtDir,
          attemptId: 'att02',
          platform: 'linux',
          execFn: () => {
            fs.writeFileSync(
              attemptDiagPath,
              JSON.stringify({ attemptId: 'att02', pid: 901, port: 19092, stopStatus: 'UNSAFE', preState: { state: 'Z' }, postState: { state: 'Z' }, error: 'bad' }),
              'utf8',
            );
            const err = new Error('Command failed');
            err.status = 1;
            err.stderr = 'https://qauser:TopSecretPass!@127.0.0.1:8080/fail Authorization: Digest username="qa", response="digestResp99" Authorization: Bearer abc.def.ghi password=leak';
            throw err;
          },
        }),
        (err) => {
          assert.match(err.message, /QA service control failed \(stop kafka, attempt=att02, status=1/);
          assert.match(err.message, /<REDACTED>/);
          assert.doesNotMatch(err.message, /TopSecretPass|digestResp99|abc\.def\.ghi|leak/);
          assert.match(err.message, /"stopStatus":"UNSAFE"/);
          assert.equal(err.cause, undefined);
          assert.equal(err.stderr, undefined);
          return true;
        },
      );

      // 2b) Does not create nonexistent explicit runtimeDir when checking before controller
      const missingDir = path.join(tmp, 'never-created-rt');
      assert.throws(() => controlQaService('stop', 'kafka', { runtimeDir: missingDir, platform: 'linux' }), /QA_SESSION_INVALID/);
      assert.equal(fs.existsSync(missingDir), false);

      // 3) withQaOutage does NOT call start when stop throws AND service is still running/unverified
      const calls = [];
      await assert.rejects(
        withQaOutage('kafka', async () => {}, {
          runtimeDir: rtDir,
          checkTargetStopped: async () => false,
          controlFn: (action, target) => {
            calls.push(`${action}:${target}`);
            if (action === 'stop') throw new Error('stop broke');
            return '';
          },
        }),
        /stop broke/,
      );
      assert.deepEqual(calls, ['stop:kafka']);

      // 4) withQaOutage passes selected runtimeDir to stop, restart(), and recovery start; rejected checkTargetStopped keeps stop error
      const routedCalls = [];
      await withQaOutage(
        'inventory',
        async ({ restart }) => {
          restart();
        },
        {
          runtimeDir: rtDir,
          controlFn: (action, target, opts) => {
            routedCalls.push({ action, target, runtimeDir: opts?.runtimeDir });
            return action === 'stop'
              ? 'QA_CONTROL_STOP target=inventory status=STOPPED_GRACEFUL port=8083'
              : 'QA_CONTROL_START target=inventory pid=555 port=8083';
          },
        },
      );
      assert.deepEqual(routedCalls, [
        { action: 'stop', target: 'inventory', runtimeDir: rtDir },
        { action: 'start', target: 'inventory', runtimeDir: rtDir },
      ]);

      await assert.rejects(
        withQaOutage('inventory', async () => {}, {
          runtimeDir: rtDir,
          checkTargetStopped: async () => {
            throw new Error('probe crashed');
          },
          controlFn: () => {
            throw new Error('original stop error');
          },
        }),
        /original stop error/,
      );

      // 4b) withQaOutage DOES recover when stop failed on acknowledgment AFTER verified service exit, preserving stop error
      const recoverCalls = [];
      await assert.rejects(
        withQaOutage('inventory', async () => {}, {
          runtimeDir: rtDir,
          checkTargetStopped: async () => true,
          controlFn: (action, target, opts) => {
            recoverCalls.push({ action, target, requireStopped: Boolean(opts?.requireStopped) });
            if (action === 'stop') throw new Error('ack write ENOSPC');
            return 'QA_CONTROL_START target=inventory pid=555 port=8083';
          },
        }),
        /ack write ENOSPC/,
      );
      assert.deepEqual(recoverCalls, [
        { action: 'stop', target: 'inventory', requireStopped: false },
        { action: 'start', target: 'inventory', requireStopped: true },
      ]);

      // 5) canVerifyStoppedSessionTarget verifies full valid marker + matching sessionId + EXITED + released port
      const sid = 'a1b2c3d4e5f6';
      fs.writeFileSync(path.join(rtDir, '.brevik-qa-marker'), `brevik-qa-runtime\ncreated=2026-12-16T00:00:00Z\nsessionId=${sid}\n`, 'utf8');
      fs.writeFileSync(
        path.join(rtDir, 'qa-env.json'),
        JSON.stringify({ sessionId: sid, mysqlPort: 3307, kafkaPort: 19092, gatewayPort: 8080, spaPort: 4200 }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(rtDir, 'pids.json'),
        JSON.stringify([{ name: 'inventory', kind: 'process', sessionId: sid, pid: 888, port: 8083, startTimeTicks: '100', commandMatch: '/qa/inv' }]),
        'utf8',
      );
      assert.equal(
        await canVerifyStoppedSessionTarget('inventory', rtDir, {
          evalIdentityFn: () => 'EXITED',
          isPortOpenFn: async () => false,
        }),
        true,
      );
      assert.equal(
        await canVerifyStoppedSessionTarget('inventory', rtDir, {
          evalIdentityFn: () => 'OWNED',
          isPortOpenFn: async () => true,
        }),
        false,
      );

      // 6) withQaOutage preserves falsy rejection (undefined) after successful restart & never masks primary error
      let restartedUndefined = false;
      await assert.rejects(
        withQaOutage(
          'inventory',
          async () => {
            throw undefined;
          },
          {
            runtimeDir: rtDir,
            controlFn: (action) => {
              if (action === 'start') restartedUndefined = true;
              return action === 'stop'
                ? 'QA_CONTROL_STOP target=inventory status=STOPPED_GRACEFUL port=8083'
                : 'QA_CONTROL_START target=inventory pid=556 port=8083';
            },
          },
        ),
        (thrown) => thrown === undefined,
      );
      assert.equal(restartedUndefined, true);

      await assert.rejects(
        withQaOutage(
          'inventory',
          async () => {
            throw new Error('primary assertion failed');
          },
          {
            runtimeDir: rtDir,
            controlFn: (action) => {
              if (action === 'stop') return 'QA_CONTROL_STOP target=inventory status=STOPPED_GRACEFUL port=8083';
              throw new Error('restart timed out');
            },
          },
        ),
        /primary assertion failed; QA_OUTAGE_RECOVERY_FAILED \(start inventory\): restart timed out/,
      );
    });
  });

  test('F-01: complete diagnostic error sanitization leaves zero secrets across stacks, nested causes, properties, util.inspect, and Playwright output', async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'rt-sec');
      fs.mkdirSync(path.join(rtDir, 'logs'), { recursive: true });
      const sid = 'cafe12345678';
      const dbPass = 'DbPassSecret77!';
      const jwtSecret = 'JwtSigningSecret88!!';
      const internalSecret = 'InternalSvcSecret99!';
      const urlSecret = 'UrlCredPass55!';
      const headerToken = 'TokHeaderSecret66';
      const keyValSecret = 'KvPass44!';
      const envSecret = 'EnvTokenSecret33';

      fs.writeFileSync(path.join(rtDir, '.brevik-qa-marker'), `brevik-qa-runtime\ncreated=2026-12-16T00:00:00Z\nsessionId=${sid}\n`, 'utf8');
      fs.writeFileSync(
        path.join(rtDir, 'qa-env.json'),
        JSON.stringify({ sessionId: sid, dbPass, jwtSecret, internalSecret, mysqlPort: 3307, kafkaPort: 19092, gatewayPort: 8080, spaPort: 4200 }),
        'utf8',
      );
      fs.writeFileSync(path.join(rtDir, 'pids.json'), '[]', 'utf8');

      const prevEnvVal = process.env.QA_SYNTHETIC_API_TOKEN;
      process.env.QA_SYNTHETIC_API_TOKEN = envSecret;
      try {
        const innerCause = new Error(`Root cause: ${jwtSecret} internal=${internalSecret}`);
        innerCause.stdout = `inner-out https://qa:${urlSecret}@127.0.0.1:8080/secret`;
        Object.defineProperty(innerCause, 'hiddenSecret', { value: dbPass, enumerable: false });

        const diagFile = path.join(rtDir, 'logs', 'control-stop-kafka-sec01.diag.json');
        let capturedErr = null;
        try {
          controlQaService('stop', 'kafka', {
            runtimeDir: rtDir,
            attemptId: 'sec01',
            platform: 'linux',
            execFn: () => {
              fs.writeFileSync(
                diagFile,
                JSON.stringify({ attemptId: 'sec01', sessionId: sid, pid: 99, port: 19092, stopStatus: 'UNSAFE', error: `failed pwd=${keyValSecret} ${dbPass}` }),
                'utf8',
              );
              const subErr = new Error(`Command failed: https://u:${urlSecret}@host ${dbPass} ${envSecret}`);
              subErr.status = 1;
              subErr.signal = 'SIGTERM';
              subErr.cause = innerCause;
              subErr.stdout = `stdout bearer ${headerToken}`;
              subErr.stderr = `Authorization: Bearer ${headerToken}\npassword=${keyValSecret}\n${jwtSecret}\n${internalSecret}\n${envSecret}`;
              subErr.output = [null, subErr.stdout, subErr.stderr];
              Object.defineProperty(subErr, 'rawEnv', { value: `SECRET=${dbPass}`, enumerable: false });
              throw subErr;
            },
          });
        } catch (err) {
          capturedErr = err;
        }

        assert.ok(capturedErr instanceof Error);
        assert.match(capturedErr.message, /stop kafka.*attempt=sec01.*status=1/);
        assert.equal(capturedErr.status, 1);
        assert.equal(capturedErr.signal, 'SIGTERM');
        assert.equal(capturedErr.action, 'stop');
        assert.equal(capturedErr.target, 'kafka');
        assert.equal(capturedErr.attemptId, 'sec01');

        // Verify nested sanitized cause preserves safe context without leaking secrets
        const nested = sanitizeErrorObject(
          Object.assign(new Error(`Outer https://u:${urlSecret}@127.0.0.1:8080/p`), {
            cause: innerCause,
            stdout: `leak ${jwtSecret}`,
            stderr: `Authorization: Bearer ${headerToken}`,
          }),
          { extraSecrets: [dbPass, jwtSecret, internalSecret] },
        );

        const forbidden = [dbPass, jwtSecret, internalSecret, urlSecret, headerToken, keyValSecret, envSecret];
        const inspectOut = util.inspect(capturedErr, { showHidden: true, depth: 5 });
        const nestedInspectOut = util.inspect(nested, { showHidden: true, depth: 5 });
        const serializedPlaywright = JSON.stringify({
          message: capturedErr.message,
          stack: capturedErr.stack,
          ownProps: Object.getOwnPropertyNames(capturedErr).map((k) => [k, capturedErr[k]]),
          nestedMessage: nested.message,
          nestedCauseMsg: nested.cause?.message,
          nestedCauseStack: nested.cause?.stack,
        });
        const diagContent = fs.readFileSync(diagFile, 'utf8');

        for (const secret of forbidden) {
          assert.equal(capturedErr.message.includes(secret), false, `Secret leaked in message`);
          assert.equal((capturedErr.stack || '').includes(secret), false, `Secret leaked in stack`);
          assert.equal(inspectOut.includes(secret), false, `Secret leaked in util.inspect`);
          assert.equal(nestedInspectOut.includes(secret), false, `Secret leaked in nested util.inspect`);
          assert.equal(serializedPlaywright.includes(secret), false, `Secret leaked in Playwright JSON`);
        }
        assert.equal(diagContent.includes('UNSAFE'), true);
      } finally {
        if (prevEnvVal === undefined) delete process.env.QA_SYNTHETIC_API_TOKEN;
        else process.env.QA_SYNTHETIC_API_TOKEN = prevEnvVal;
      }
    });
  });

  test('F-02: verified session ownership enforces marker format, session matching, target ports, listener checks, and replacement defense', async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'rt-f02');
      fs.mkdirSync(rtDir, { recursive: true });
      const sid = '11223344aabb';
      const writeValid = ({ markerBody, envObj, pids } = {}) => {
        fs.writeFileSync(
          path.join(rtDir, '.brevik-qa-marker'),
          markerBody ?? `brevik-qa-runtime\ncreated=2026-12-16T01:00:00Z\nsessionId=${sid}\n`,
          'utf8',
        );
        fs.writeFileSync(
          path.join(rtDir, 'qa-env.json'),
          JSON.stringify(envObj ?? { sessionId: sid, mysqlPort: 3307, kafkaPort: 19092, gatewayPort: 8080, spaPort: 4200 }),
          'utf8',
        );
        fs.writeFileSync(
          path.join(rtDir, 'pids.json'),
          JSON.stringify(pids ?? [{ name: 'inventory', kind: 'process', sessionId: sid, pid: 500, port: 8083, startTimeTicks: '100', commandMatch: rtDir }]),
          'utf8',
        );
      };

      // Missing marker
      const missingRes = await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true });
      assert.equal(missingRes.verifiedStopped, false);
      assert.equal(missingRes.reason, 'INVALID_MARKER');

      // Valid owned stopped target
      writeValid();
      const okRes = await inspectRecoveryTargetState('inventory', rtDir, {
        requireSessionId: true,
        expectedSessionId: sid,
        evalIdentityFn: () => 'EXITED',
        isPortOpenFn: async () => false,
      });
      assert.equal(okRes.verifiedStopped, true);
      assert.equal(okRes.reason, 'VERIFIED_STOPPED');

      // Malformed marker (bad header & missing sessionId)
      writeValid({ markerBody: `wrong-header\ncreated=2026-12-16T01:00:00Z\nsessionId=${sid}\n` });
      assert.equal((await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true })).reason, 'INVALID_MARKER');
      writeValid({ markerBody: 'brevik-qa-runtime\ncreated=2026-12-16T01:00:00Z\n' });
      assert.equal((await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true })).reason, 'INVALID_MARKER');

      // Session identity mismatch (marker vs env, entry vs env, expectedSessionId replacement)
      writeValid({ markerBody: 'brevik-qa-runtime\ncreated=2026-12-16T01:00:00Z\nsessionId=deadbeef0000\n' });
      assert.equal((await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true })).reason, 'SESSION_MISMATCH');

      writeValid({
        pids: [{ name: 'inventory', kind: 'process', sessionId: 'other99999999', pid: 500, port: 8083, startTimeTicks: '100', commandMatch: rtDir }],
      });
      assert.equal((await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true })).reason, 'SESSION_MISMATCH');

      writeValid();
      assert.equal(
        (await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true, expectedSessionId: 'replaced0000' })).reason,
        'SESSION_MISMATCH',
      );

      // Invalid / missing / reserved 3306 / mismatched port metadata
      for (const badPort of [undefined, 0, -1, 'not-a-port', 3306, 9999]) {
        writeValid({
          pids: [{ name: 'inventory', kind: 'process', sessionId: sid, pid: 500, port: badPort, startTimeTicks: '100', commandMatch: rtDir }],
        });
        const badPortRes = await inspectRecoveryTargetState('inventory', rtDir, {
          requireSessionId: true,
          evalIdentityFn: () => 'EXITED',
          isPortOpenFn: async () => false,
        });
        assert.equal(badPortRes.verifiedStopped, false);
        assert.equal(badPortRes.reason, 'INVALID_TARGET_METADATA');
      }

      // Unexpected target identities
      writeValid();
      assert.equal(
        (await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true, evalIdentityFn: () => 'SKIPPED_PID_REUSED', isPortOpenFn: async () => false })).reason,
        'PID_REUSED',
      );
      assert.equal(
        (await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true, evalIdentityFn: () => 'SKIPPED_IDENTITY_UNVERIFIED', isPortOpenFn: async () => false })).reason,
        'IDENTITY_UNVERIFIED',
      );
      assert.equal(
        (await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true, evalIdentityFn: () => 'OWNED', isPortOpenFn: async () => false })).reason,
        'STILL_RUNNING',
      );

      // Occupied listener after termination
      assert.equal(
        (await inspectRecoveryTargetState('inventory', rtDir, { requireSessionId: true, evalIdentityFn: () => 'EXITED', isPortOpenFn: async () => true })).reason,
        'PORT_OCCUPIED',
      );

      // validateRuntimeSession direct check rejects symlinked marker/env
      assert.throws(() => validateRuntimeSession(path.join(tmp, 'nonexistent'), { requireSessionId: true }), /QA_SESSION_INVALID/);
    });
  });

  test('F-03: per-attempt result/diag files stay isolated under concurrency and reject unsafe or malformed artifacts', async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'rt-f03');
      fs.mkdirSync(path.join(rtDir, 'logs'), { recursive: true });
      const sid = 'fedcba987654';

      // Path containment & attemptId validation
      assert.throws(() => assertSafePathWithinDir(path.join(tmp, 'outside.txt'), rtDir, 'result-file'), /UNSAFE_FILE_PATH/);
      assert.throws(() => validateAttemptId('../bad'), /INVALID_ATTEMPT_ID/);

      // Two concurrent/interleaved control calls for same target & different targets do NOT clobber each other
      const [outA, outB, outC] = await Promise.all([
        Promise.resolve().then(() => controlQaService('stop', 'kafka', {
          runtimeDir: rtDir,
          attemptId: 'conc_a1',
          expectedSessionId: sid,
          platform: 'linux',
          execFn: (_cmd, args) => {
            const rf = args[args.indexOf('--result-file') + 1];
            fs.writeFileSync(rf, `QA_CONTROL_STOP target=kafka status=STOPPED_GRACEFUL port=19092 session=${sid} attempt=conc_a1\n`, 'utf8');
          },
        })),
        Promise.resolve().then(() => controlQaService('stop', 'kafka', {
          runtimeDir: rtDir,
          attemptId: 'conc_a2',
          expectedSessionId: sid,
          platform: 'linux',
          execFn: (_cmd, args) => {
            const rf = args[args.indexOf('--result-file') + 1];
            fs.writeFileSync(rf, `QA_CONTROL_STOP target=kafka status=ALREADY_EXITED port=19092 session=${sid} attempt=conc_a2\n`, 'utf8');
          },
        })),
        Promise.resolve().then(() => controlQaService('start', 'inventory', {
          runtimeDir: rtDir,
          attemptId: 'conc_b1',
          expectedSessionId: sid,
          platform: 'linux',
          execFn: (_cmd, args) => {
            const rf = args[args.indexOf('--result-file') + 1];
            fs.writeFileSync(rf, `QA_CONTROL_START target=inventory pid=444 port=8083 session=${sid} attempt=conc_b1\n`, 'utf8');
          },
        })),
      ]);
      assert.match(outA, /attempt=conc_a1/);
      assert.match(outB, /attempt=conc_a2/);
      assert.match(outC, /attempt=conc_b1/);
      assert.equal(fs.readdirSync(path.join(rtDir, 'logs')).filter((f) => f.startsWith('control-result-')).length, 0);

      // Reject pre-existing custom result file, missing result file, malformed tokens, mismatched session/attempt
      const existingCustom = path.join(rtDir, 'logs', 'custom.txt');
      fs.writeFileSync(existingCustom, 'stale', 'utf8');
      assert.throws(() => controlQaService('stop', 'kafka', { runtimeDir: rtDir, resultFile: existingCustom, platform: 'linux', execFn: () => {} }), /STALE_RESULT_FILE/);
      assert.throws(() => controlQaService('stop', 'kafka', { runtimeDir: rtDir, attemptId: 'miss01', platform: 'linux', execFn: () => {} }), /did not produce status file/);
      assert.throws(() => parseControlResult('QA_CONTROL_STOP target=kafka status=BAD port=8083', { action: 'stop', target: 'kafka' }), /invalid port|unsafe stop status/i);
      assert.throws(() => parseControlResult('QA_CONTROL_STOP target=kafka status=STOPPED_GRACEFUL port=19092 attempt=other', { action: 'stop', target: 'kafka', expectedAttemptId: 'mine', requireAttempt: true }), /attempt mismatch/i);
      assert.throws(() => parseControlResult(`QA_CONTROL_STOP target=kafka status=STOPPED_GRACEFUL port=19092 session=wrong attempt=m1`, { action: 'stop', target: 'kafka', expectedAttemptId: 'm1', expectedSessionId: sid, requireAttempt: true, requireSession: true }), /session mismatch/i);
      assert.doesNotThrow(() => parseControlResult(`QA_CONTROL_START target=mysql pid=0 port=3307 session=${sid} attempt=m2`, { action: 'start', target: 'mysql', platform: 'linux', expectedAttemptId: 'm2', expectedSessionId: sid, requireAttempt: true, requireSession: true }));
      assert.throws(() => parseControlResult(`QA_CONTROL_START target=mysql pid=22024 port=3307 session=${sid} attempt=m3`, { action: 'start', target: 'mysql', platform: 'linux', expectedAttemptId: 'm3', expectedSessionId: sid, requireAttempt: true, requireSession: true }), /invalid start PID/i);
      assert.doesNotThrow(() => parseControlResult('QA_CONTROL_START target=mysql pid=22024 port=3307', { action: 'start', target: 'mysql', platform: 'win32' }));
      assert.throws(() => parseControlResult('QA_CONTROL_START target=mysql pid=0 port=3307', { action: 'start', target: 'mysql', platform: 'win32' }), /invalid start PID/i);
    });
  });

  test('F-04: real workflow summary validator rejects missing fields, booleans, floats, strings, duplicates, and flaky/total mismatches', async () => {
    await withTempDir(async (tmp) => {
      const validatorPath = path.join(import.meta.dirname, 'validate-qa-summary.py');
      const repFiles = {};
      for (const s of ['smoke', 'e2e', 'recovery', 'security']) {
        const rp = path.join(tmp, `${s}.json`);
        fs.writeFileSync(rp, '{}', 'utf8');
        repFiles[s] = rp;
      }
      const makeValidSummary = () => ({
        timestamp: '2026-12-16T01:00:00Z',
        suites: Object.fromEntries(
          ['smoke', 'e2e', 'recovery', 'security'].map((s) => [
            s,
            { status: 'PASS', passed: 6, failed: 0, skipped: 0, notExecuted: 0, flaky: 0, infraFailed: 0, total: 6, report: repFiles[s] },
          ]),
        ),
        totalPassed: 24,
        totalFailed: 0,
        totalSkipped: 0,
        totalNotExecuted: 0,
        totalFlaky: 0,
        totalInfraFailed: 0,
        totalExpected: 24,
        overallStatus: 'PASS',
      });
      const pythonCmd = ['python3', 'python'].find((exe) => {
        const probe = spawnSync(exe, ['--version'], { encoding: 'utf8' });
        return !probe.error && probe.status === 0;
      });
      assert.ok(pythonCmd, 'Python 3 interpreter is required to test validate-qa-summary.py');
      const runPyValidator = (rawJsonText) => {
        const p = path.join(tmp, `summary-${Math.random().toString(36).slice(2)}.json`);
        fs.writeFileSync(p, rawJsonText, 'utf8');
        const res = spawnSync(pythonCmd, [validatorPath, p], { encoding: 'utf8' });
        assert.equal(res.error, undefined, `Python launch failed: ${res.error?.message}`);
        return res;
      };

      // Positive 24/24 pass
      const passRes = runPyValidator(JSON.stringify(makeValidSummary()));
      assert.equal(passRes.status, 0, passRes.stderr);

      // Missing field (notExecuted omitted instead of explicit 0)
      const missingField = makeValidSummary();
      delete missingField.suites.recovery.notExecuted;
      assert.notEqual(runPyValidator(JSON.stringify(missingField)).status, 0);

      // Boolean used where integer required
      const boolCount = makeValidSummary();
      boolCount.suites.e2e.flaky = false;
      assert.notEqual(runPyValidator(JSON.stringify(boolCount)).status, 0);

      // Float (literal 6.0 and 6.5) & numeric string & negative & null
      const floatLiteralJson = JSON.stringify(makeValidSummary()).replace('"passed":6', '"passed":6.0');
      assert.notEqual(runPyValidator(floatLiteralJson).status, 0);
      const floatCount = makeValidSummary();
      floatCount.suites.smoke.passed = 6.5;
      assert.notEqual(runPyValidator(JSON.stringify(floatCount)).status, 0);

      const strCount = makeValidSummary();
      strCount.totalPassed = '24';
      assert.notEqual(runPyValidator(JSON.stringify(strCount)).status, 0);

      const negCount = makeValidSummary();
      negCount.suites.security.skipped = -1;
      assert.notEqual(runPyValidator(JSON.stringify(negCount)).status, 0);

      const nullVal = makeValidSummary();
      nullVal.totalFlaky = null;
      assert.notEqual(runPyValidator(JSON.stringify(nullVal)).status, 0);

      // Duplicate JSON key
      const dupJson = JSON.stringify(makeValidSummary()).replace('"smoke":{', '"smoke":{"status":"FAIL"},"smoke":{');
      assert.notEqual(runPyValidator(dupJson).status, 0);

      // Missing required suite & aggregate totalFlaky mismatch
      const missingSuite = makeValidSummary();
      delete missingSuite.suites.security;
      assert.notEqual(runPyValidator(JSON.stringify(missingSuite)).status, 0);

      const badFlaky = makeValidSummary();
      badFlaky.totalFlaky = 1;
      assert.notEqual(runPyValidator(JSON.stringify(badFlaky)).status, 0);

      // Missing report file
      const missingReport = makeValidSummary();
      missingReport.suites.e2e.report = path.join(tmp, 'does-not-exist.json');
      assert.notEqual(runPyValidator(JSON.stringify(missingReport)).status, 0);
    });
  });

  test('Linux integration: real subprocess zombie + SIGTERM stop + sanitized diag CLI behavior against real /proc', { skip: skipNonLinux }, async () => {
    await withTempDir(async (tmp) => {
      const rtDir = path.join(tmp, 'ci-linux-z');
      fs.mkdirSync(path.join(rtDir, 'logs'), { recursive: true });
      const sid = 'beef12345678';
      fs.writeFileSync(path.join(rtDir, '.brevik-qa-marker'), `brevik-qa-runtime\ncreated=${new Date().toISOString()}\nsessionId=${sid}\n`, 'utf8');

      // Child binds ephemeral loopback port 0 itself and reports the assigned port over stdout
      const uniqueCmdTag = `brevik-zombie-test-${Date.now()}`;
      const childScript = `
        import net from 'node:net';
        const s = net.createServer().listen(0, '127.0.0.1', () => {
          process.stdout.write('PORT=' + s.address().port + '\\n');
        });
        process.on('SIGTERM', () => s.close(() => process.exit(0)));
        setInterval(() => {}, 1000);
      `;
      const serverChild = spawn(process.execPath, ['--input-type=module', '-e', childScript, uniqueCmdTag], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      try {
        const port = await new Promise((resolve, reject) => {
          let buf = '';
          const deadline = setTimeout(() => reject(new Error('Fake child failed to report listening port')), 5000);
          serverChild.stdout.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            const m = /PORT=(\d+)/.exec(buf);
            if (m) {
              clearTimeout(deadline);
              resolve(Number(m[1]));
            }
          });
          serverChild.once('exit', (c) => {
            clearTimeout(deadline);
            reject(new Error(`Fake child exited before reporting port: ${c}`));
          });
        });

        const stat = parseProcStat(fs.readFileSync(`/proc/${serverChild.pid}/stat`, 'utf8'));
        const ctrlPort = port < 65535 ? port + 1 : port - 1;
        fs.writeFileSync(
          path.join(rtDir, 'qa-env.json'),
          JSON.stringify({ sessionId: sid, mysqlPort: 3307, kafkaPort: port, kafkaControllerPort: ctrlPort, gatewayPort: 8080, spaPort: 4200, kafkaEnabled: true }),
          'utf8',
        );
        fs.writeFileSync(
          path.join(rtDir, 'pids.json'),
          JSON.stringify([{ name: 'kafka', kind: 'process', sessionId: sid, pid: serverChild.pid, port, startTimeTicks: stat.startTimeTicks, commandMatch: uniqueCmdTag }]),
          'utf8',
        );

        const linuxStackPath = path.join(import.meta.dirname, 'linux-qa-stack.mjs');
        const rf1 = path.join(rtDir, 'logs', 'control-result-1.txt');
        const rf2 = path.join(rtDir, 'logs', 'control-result-2.txt');
        // Running child receives SIGTERM via real control CLI subprocess -> STOPPED_GRACEFUL even while un-reaped zombie in this test parent!
        const res1 = spawnSync(
          process.execPath,
          [linuxStackPath, 'control', '--action', 'stop', '--target', 'kafka', '--runtime-dir', rtDir, '--result-file', rf1, '--expected-session-id', sid, '--attempt-id', 'linz1'],
          { encoding: 'utf8' },
        );
        assert.equal(res1.status, 0, `First stop failed: ${res1.stderr}`);
        assert.match(fs.readFileSync(rf1, 'utf8'), /QA_CONTROL_STOP target=kafka status=STOPPED_GRACEFUL/);

        // Repeating stop while child is STILL an un-reaped zombie returns ALREADY_EXITED cleanly
        const res2 = spawnSync(
          process.execPath,
          [linuxStackPath, 'control', '--action', 'stop', '--target', 'kafka', '--runtime-dir', rtDir, '--result-file', rf2, '--expected-session-id', sid, '--attempt-id', 'linz2'],
          { encoding: 'utf8' },
        );
        assert.equal(res2.status, 0, `Second stop failed: ${res2.stderr}`);
        assert.match(fs.readFileSync(rf2, 'utf8'), /QA_CONTROL_STOP target=kafka status=ALREADY_EXITED/);

        // Mismatched expected-session-id must fail closed with SESSION_MISMATCH
        const resMismatch = spawnSync(
          process.execPath,
          [linuxStackPath, 'control', '--action', 'stop', '--target', 'kafka', '--runtime-dir', rtDir, '--expected-session-id', 'dead00000000', '--attempt-id', 'linz_bad'],
          { encoding: 'utf8' },
        );
        assert.notEqual(resMismatch.status, 0);
        assert.match(resMismatch.stderr, /SESSION_MISMATCH/);

        // Failing stop writes redacted attempt diagnostic JSON + [qa-control-diag] stderr
        const resErr = spawnSync(
          process.execPath,
          [linuxStackPath, 'control', '--action', 'stop', '--target', 'order', '--runtime-dir', rtDir, '--attempt-id', 'linz3'],
          { encoding: 'utf8' },
        );
        assert.notEqual(resErr.status, 0);
        assert.match(resErr.stderr, /\[qa-control-diag\].*TARGET_NOT_TRACKED/);
        assert.ok(fs.existsSync(path.join(rtDir, 'logs', 'control-stop-order-linz3.diag.json')));
      } finally {
        try {
          serverChild.kill('SIGKILL');
        } catch {}
      }
    });
  });
});
