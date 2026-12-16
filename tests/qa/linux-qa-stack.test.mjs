import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, test } from 'node:test';
import {
  acquireControlLock,
  evaluateConsolidatedTeardown,
  evaluateDockerOwnership,
  evaluateOwnedProcessIdentity,
  parseProcNetTcpListeners,
  resolveExpectedKafkaVersion,
  resolveKafkaClasspath,
  SAFE_STOP_STATUSES,
  sanitizeDiagnosticText,
  spawnTrackedProcess,
  stopStackUnlocked,
  validateKafkaClasspath,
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
