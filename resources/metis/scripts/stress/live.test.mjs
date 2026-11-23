import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stallExceeded } from './evaluate.mjs'
import {
  alignEnergy,
  assertKeystoreReady,
  buildChildEnv,
  copyLogsSnapshot,
  hashTree,
  hashUnpacked,
  readAppVersion,
  sampleEndpoints,
  startEnergySampler,
  stopEnergySampler
} from './launch.mjs'
import { OwnedSet, signalOwned } from './guards.mjs'
import { writeChecksums } from './report.mjs'
import {
  DRAFT_FAIL_MIN_SAVES,
  bindStopSignals,
  buildReport,
  driveCase,
  environmentCapture,
  exitCode,
  liveCase,
  parseArgs,
  runLive,
  scenarioFromOutcome
} from './run.mjs'

test('R-1 driveCase sums helper RSS and does not read an undefined measured', async () => {
  let clock = 0
  const calls = []
  const ctx = {
    pid: 10,
    wallMs: 11_000,
    options: { devtoolsOk: false },
    signal: new AbortController().signal,
    tracked: [],
    samples: [],
    handles: [],
    heap: [],
    leaks: {},
    draftSaves: [],
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    session: {
      async send(method, params) {
        calls.push(method)
        if (String(params?.expression || '').includes('saveDraftTranscript')) {
          return { result: { value: { applied: true } } }
        }
        return { result: { value: 1 } }
      }
    },
    deps: {
      directChildren: () => [{ pid: 11, command: 'Metis Helper' }],
      sampleProcess: (pid) => ({ rssBytes: pid === 10 ? 1_000 : 400, cpuPercent: 1 }),
      sampleOwnedHandles: () => 4,
      sampleOwnedEndpoints: () => []
    }
  }
  await driveCase('M1', ctx)
  assert.ok(ctx.samples.length >= 2)
  assert.equal(ctx.samples[0].rssBytes, 1_400)
  assert.equal(ctx.samples[0].helperRssBytes, 400)
  assert.equal(calls.includes('Runtime.evaluate'), true)
})

test('R-2 a planned 5s sample gap is not an unresponsive stall', () => {
  assert.equal(stallExceeded({ gapMs: 8_000, plannedSleepMs: 5_000, unresponsiveMs: 20 }), false)
  assert.equal(stallExceeded({ gapMs: 8_000, plannedSleepMs: 0, unresponsiveMs: 20 }), true)
  assert.equal(stallExceeded({ gapMs: 100, plannedSleepMs: 0, unresponsiveMs: 6_000 }), true)
})

test('R-5 lsof exit 1 with empty output means no sockets', () => {
  const empty = () => {
    const error = new Error('lsof empty')
    error.status = 1
    error.stdout = ''
    throw error
  }
  assert.deepEqual(sampleEndpoints(11, empty), [])
  assert.throws(() => sampleEndpoints(11, () => {
    const error = new Error('lsof broken')
    error.status = 2
    error.stdout = 'boom'
    throw error
  }), (error) => error.code === 'STRESS_SAMPLE')
})

test('R-6 ESRCH is already exited, and live partial is not a dry-run exit', () => {
  const owned = new OwnedSet()
  owned.add(42)
  assert.doesNotThrow(() => signalOwned(42, 'SIGTERM', owned, () => {
    const error = new Error('gone')
    error.code = 'ESRCH'
    throw error
  }))
  const infra = scenarioFromOutcome('M1', {
    outcome: 'error',
    attempt: 1,
    error: Object.assign(new Error('pid mismatch'), { code: 'STRESS_PID' })
  }, { started: 0, capMs: 1, commit: 'abc', dryRun: false, producedSamples: false })
  assert.equal(infra.status, 'infra-error')
  assert.equal(infra.measured, false)
  assert.equal(exitCode([infra]), 2)
  const partial = scenarioFromOutcome('M1', {
    outcome: 'completed',
    attempt: 1,
    result: { evaluation: { status: 'pass', ok: true, reasons: [], metrics: {} } }
  }, { started: 0, capMs: 1, commit: 'abc', dryRun: false, partial: true, producedSamples: true })
  assert.equal(partial.status, 'M1-partial')
  assert.equal(partial.measured, true)
  assert.equal(exitCode([partial]), 5)
  assert.equal(exitCode([{ status: 'blocked', measured: false }], { dryRun: false }), 3)
  assert.equal(exitCode([{ status: 'not_measured', measured: false }], { dryRun: true }), 4)
})

test('R-8 a signal kills the owned tree during liveCase', async () => {
  const out = mkdtempSync(join(tmpdir(), 'metis-live-'))
  const emitter = new EventEmitter()
  const killed = []
  let clock = 0
  try {
    const result = await liveCase({
      id: 'M1',
      wallMs: 11_000,
      options: { port: 9461, seed: 's', devtoolsOk: false, appCommit: 'abc123', shortSoakMs: null },
      target: { command: '/tmp/Metis', argsApp: null, cwd: '/tmp', kind: 'app', appPath: '/tmp/Metis.app' },
      outDir: out,
      signal: new AbortController().signal,
      parentEnv: { PATH: '/usr/bin' },
      signals: emitter,
      io: {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
          if (killed.length === 0) emitter.emit('SIGINT')
        },
        listenPids: () => [],
        spawnApp: () => ({ pid: 42, exitCode: 0, signalCode: null, stdout: new EventEmitter(), stderr: new EventEmitter() }),
        connectCdp: async () => ({
          async send(_method, params) {
            const expression = String(params?.expression || '')
            if (expression.includes('saveDraftTranscript')) return { result: { value: { applied: true } } }
            if (expression.includes('coach')) return { result: { value: { coach: true, osPermission: false } } }
            return { result: { value: 1 } }
          },
          close() {}
        }),
        startEnergySampler: () => ({ pid: 99, rows: [{ atMs: 1, cpuPercent: 4, energyImpact: 3 }, { atMs: 6_000, cpuPercent: 0.2, energyImpact: 1 }] }),
        stopEnergySampler: () => {},
        stopLaunched: async () => {},
        kill: (pid) => killed.push(pid),
        deps: {
          directChildren: () => [],
          sampleProcess: () => ({ rssBytes: 2_000, cpuPercent: 1 }),
          sampleOwnedHandles: () => 2,
          sampleOwnedEndpoints: () => []
        }
      }
    })
    assert.equal(killed.includes(42), true)
    assert.equal(result.scenario.status === 'pass', false)
    const resultText = readFileSync(join(out, 'M1', 'RESULT.md'), 'utf8')
    assert.equal(resultText.includes('PASS'), false)
    assert.match(resultText, result.scenario.status === 'fail' ? /FAIL/ : new RegExp(result.scenario.status))
    assert.equal(readFileSync(join(out, 'M1', 'heap.json'), 'utf8').includes('['), true)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('bundle hash and log snapshot do not delete the source', () => {
  const root = mkdtempSync(join(tmpdir(), 'metis-hash-'))
  const app = join(root, 'Metis.app')
  const contents = join(app, 'Contents')
  mkdirSync(contents, { recursive: true })
  writeFileSync(join(contents, 'Info.plist'), '<key>CFBundleShortVersionString</key><string>9.9.9</string>\n')
  const home = mkdtempSync(join(tmpdir(), 'metis-home-'))
  const logDir = join(home, 'Library', 'Logs', 'asktoto')
  mkdirSync(logDir, { recursive: true })
  writeFileSync(join(logDir, 'main.log'), 'synthetic boot\n')
  try {
    assert.equal(readAppVersion(app), '9.9.9')
    assert.equal(typeof hashTree(contents), 'string')
    const manifest = copyLogsSnapshot(home, join(root, 'evidence'))
    assert.equal(manifest.deleted, false)
    assert.equal(manifest.present, true)
    assert.equal(manifest.files[0].name, 'main.log')
    assert.equal(manifest.files[0].sha256.length, 64)
    assert.equal(readFileSync(join(logDir, 'main.log'), 'utf8'), 'synthetic boot\n')
    const evidenceText = readFileSync(join(root, 'evidence', 'before-run', 'asktoto-logs-manifest.json'), 'utf8')
    assert.equal(evidenceText.includes('synthetic boot'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('H-2 runLive installs the signal handler, aborts as infra, and deletes the profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'metis-h2-'))
  const app = join(root, 'Metis.app')
  mkdirSync(join(app, 'Contents'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'Info.plist'), '<key>CFBundleShortVersionString</key><string>7.0.0</string>\n')
  const out = join(root, 'out')
  const home = join(root, 'home')
  mkdirSync(home)
  const emitter = new EventEmitter()
  const killed = []
  const trace = {}
  let sawHandler = false
  const child = { pid: 42, exitCode: null, signalCode: null, stdout: { on() {} }, stderr: { on() {} } }
  try {
    const result = await runLive(
      {
        app,
        appCommit: 'abc123',
        cases: ['M1'],
        out,
        port: 9461,
        seed: 'h2',
        shortSoakMs: 15_000,
        allowUnsafeKeystore: true
      },
      {
        platform: 'darwin',
        home,
        freeBytes: 8 * 1024 ** 3,
        execFileSync: () => '',
        signals: emitter,
        trace,
        io: {
          listenPids: () => [],
          spawnApp: () => child,
          startEnergySampler: () => null,
          ensureFree: () => {},
          connectCdp: async () => ({
            async send() {
              return { result: { value: { coach: true, applied: true, performance: { usedBytes: 10 } } } }
            },
            close() {}
          }),
          sleep: async () => {
            sawHandler = emitter.listenerCount('SIGINT') > 0
            emitter.emit('SIGINT')
          },
          stopLaunched: async (snapshot) => {
            killed.push(snapshot.pid)
            child.exitCode = 0
          },
          deps: {
            directChildren: () => [],
            sampleProcess: () => ({ rssBytes: 1000, cpuPercent: 0 }),
            sampleOwnedHandles: () => 1,
            sampleOwnedEndpoints: () => []
          }
        }
      }
    )
    assert.equal(sawHandler, true)
    assert.equal(emitter.listenerCount('SIGINT'), 0)
    assert.deepEqual(killed, [42])
    assert.equal(result.code, 2)
    assert.equal(existsSync(trace.profile), false)
    const env = JSON.parse(readFileSync(join(out, 'env.json'), 'utf8'))
    assert.equal(env.freeGiB, 8)
    assert.equal(env.allowUnsafeKeystore, true)
    const results = readFileSync(join(out, 'results.json'), 'utf8')
    assert.equal(results.includes('PASS'), false)
    assert.match(results, /infra-error/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('H-3 energy samples and elapsed time share one clock, and top covers helpers', () => {
  const samples = [
    { tMs: 0, atEpochMs: 1_700_000_000_000 },
    { tMs: 5_000, atEpochMs: 1_700_000_005_000 }
  ]
  const rows = [
    { atMs: 1, cpuPercent: 99, energyImpact: 99 },
    { atMs: 1_700_000_000_000, cpuPercent: 3, energyImpact: 1 },
    { atMs: 1_700_000_000_040, cpuPercent: 4, energyImpact: 1 },
    { atMs: 1_700_000_005_000, cpuPercent: 80, energyImpact: 9 }
  ]
  const aligned = alignEnergy(samples, rows)
  assert.equal(aligned[0].cpuPercent, 7)
  assert.equal(aligned[1].cpuPercent, 80)
  assert.equal(aligned[1].energyImpact, 9)
  const dir = mkdtempSync(join(tmpdir(), 'metis-h3-'))
  const calls = []
  const sampler = startEnergySampler([10, 11], join(dir, 'top.txt'), (command, args) => {
    calls.push([command, [...args]])
    return { pid: 300 + calls.length, stdout: { on() {} } }
  })
  try {
    assert.deepEqual(calls.map((call) => call[1][call[1].indexOf('-pid') + 1]), ['10', '11'])
    assert.deepEqual(sampler.pids, [10, 11])
  } finally {
    const owned = new OwnedSet()
    for (const child of sampler.children) owned.add(child.pid)
    stopEnergySampler(sampler, { owned, lookup: () => ({ command: 'top' }), kill() {} })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('H-4 stall check subtracts the measured sleep, including the last sample', async () => {
  let clock = 0
  const ctx = {
    pid: 10,
    wallMs: 13_000,
    options: { devtoolsOk: false },
    signal: new AbortController().signal,
    tracked: [],
    samples: [],
    handles: [],
    heap: [],
    leaks: {},
    draftSaves: [],
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    session: { async send() { return { result: { value: { applied: true } } } } },
    deps: {
      directChildren: () => [],
      sampleProcess: () => {
        clock += 800
        return { rssBytes: 1000, cpuPercent: 1 }
      },
      sampleOwnedHandles: () => {
        clock += 200
        return 2
      },
      sampleOwnedEndpoints: () => []
    }
  }
  await driveCase('M1', ctx)
  const last = ctx.samples[ctx.samples.length - 1]
  assert.ok(ctx.samples.length >= 3)
  assert.equal(last.plannedSleepMs, 5_000)
  assert.equal(last.gapMs > last.plannedSleepMs, true)
  assert.equal(stallExceeded(last), false)
})

test('H-5 refuses an old app, accepts 7.1 and an allowlisted commit, and stubs security', () => {
  assert.throws(() => assertKeystoreReady({ version: '7.0.9', commit: 'not-listed' }), /older than 7\.1\.0/)
  assert.equal(assertKeystoreReady({ version: '7.1.0' }).via, 'version')
  assert.equal(assertKeystoreReady({ version: '7.0.0', commit: 'fixed', allow: ['fixed'] }).via, 'allowlist')
  const override = assertKeystoreReady({ version: '6.0.0', override: true })
  assert.equal(override.override, true)
  assert.equal(override.via, 'override')
  const root = mkdtempSync(join(tmpdir(), 'metis-h5-'))
  try {
    const env = buildChildEnv({ PATH: '/usr/bin' }, { userData: join(root, 'user'), tmp: join(root, 'tmp') })
    const result = spawnSync('security', [], { env, encoding: 'utf8' })
    assert.equal(result.status, 44)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('H-5 aborts when security appears in the app process tree', async (t) => {
  const commands = [
    '/usr/bin/security',
    '/usr/bin/security find-generic-password -s asktoto',
    'security find-generic-password'
  ]
  for (const command of commands) {
    await t.test(`aborts when a direct child command is ${command}`, async () => {
    let clock = 0
    const ctx = {
      pid: 10,
      wallMs: 20_000,
      options: { devtoolsOk: false },
      signal: new AbortController().signal,
      tracked: [],
      samples: [],
      handles: [],
      heap: [],
      leaks: {},
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
      },
      session: { async send() { return { result: { value: { applied: true } } } } },
      deps: {
        directChildren: () => [{ pid: 77, command }],
        sampleProcess: () => ({ rssBytes: 10, cpuPercent: 0 }),
        sampleOwnedHandles: () => 1,
        sampleOwnedEndpoints: () => []
      }
    }
    await assert.rejects(() => driveCase('M1', ctx), (error) => error.code === 'STRESS_INTERRUPTED')
    })
  }
})

test('H-6 evidence keeps only the log manifest and a private backup stays outside it', () => {
  const root = mkdtempSync(join(tmpdir(), 'metis-h6-'))
  const home = join(root, 'home')
  const out = join(root, 'evidence')
  const backup = join(root, 'evidence.logs-backup')
  const logDir = join(home, 'Library', 'Logs', 'asktoto')
  mkdirSync(logDir, { recursive: true })
  writeFileSync(join(logDir, 'main.log'), 'synthetic boot line\n')
  symlinkSync(join(logDir, 'main.log'), join(logDir, 'linked.log'))
  try {
    const manifest = copyLogsSnapshot(home, out, { backupDir: backup })
    assert.equal(manifest.files.some((file) => file.name === 'main.log' && file.sha256.length === 64 && file.size > 0 && file.mtimeMs > 0), true)
    assert.equal(manifest.files.find((file) => file.name === 'linked.log').sha256, null)
    const evidenceText = readFileSync(join(out, 'before-run', 'asktoto-logs-manifest.json'), 'utf8')
    assert.equal(evidenceText.includes('synthetic boot line'), false)
    assert.equal(readFileSync(join(backup, 'main.log'), 'utf8'), 'synthetic boot line\n')
    assert.equal(statSync(backup).mode & 0o777, 0o700)
    assert.equal(statSync(join(backup, 'main.log')).mode & 0o777, 0o600)
    assert.equal(existsSync(join(backup, 'linked.log')), false)
    symlinkSync(join(out, 'before-run'), join(out, 'loop'))
    const hashed = writeChecksums(out)
    assert.equal(hashed.some((name) => name.includes('logs-backup') || name === 'loop'), false)
    assert.throws(() => copyLogsSnapshot(home, out, { backupDir: join(out, 'inside') }), /outside/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('H-7 buildReport keeps bundleSha256 and unpacked hash ignores the rest of the tree', () => {
  const report = buildReport({
    options: { seed: 's', port: 9461 },
    scenarios: [],
    commit: 'c',
    mode: 'live',
    app: { bundleSha256: 'abc123', version: '7.1.0' }
  })
  assert.equal(report.app.bundleSha256, 'abc123')
  const root = mkdtempSync(join(tmpdir(), 'metis-h7-'))
  try {
    mkdirSync(join(root, 'out'), { recursive: true })
    mkdirSync(join(root, 'secret'), { recursive: true })
    writeFileSync(join(root, 'out', 'main.js'), 'build\n')
    writeFileSync(join(root, 'package.json'), '{"name":"metis"}\n')
    writeFileSync(join(root, 'secret', 'token'), 'hidden\n')
    const first = hashUnpacked(root)
    writeFileSync(join(root, 'secret', 'token'), 'changed\n')
    assert.equal(hashUnpacked(root), first)
    writeFileSync(join(root, 'out', 'main.js'), 'changed\n')
    assert.notEqual(hashUnpacked(root), first)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('H-8 a live run that measures nothing does not exit 4', () => {
  assert.equal(exitCode([{ status: 'not_measured', measured: false }], { dryRun: false }), 6)
  assert.equal(exitCode([{ status: 'not_measured', measured: false }], { dryRun: true }), 4)
  const readme = readFileSync(new URL('./README-STRESS.md', import.meta.url), 'utf8')
  assert.equal(readme.includes('M4 launches'), false)
  assert.match(readme, /Exit 6/)
  assert.match(readme, /Live M2, M3, M4, M5, M6 and M7 are blocked before the app starts/)
})

test('H-9 the 1% draft rule waits for a minimum sample count', async () => {
  assert.equal(DRAFT_FAIL_MIN_SAVES, 100)
  let early = 0
  let clock = 0
  const earlyCtx = {
    pid: 10,
    wallMs: 16_000,
    options: { devtoolsOk: false },
    signal: new AbortController().signal,
    tracked: [],
    samples: [],
    handles: [],
    heap: [],
    leaks: {},
    draftSaves: [],
    now: () => clock,
    sleep: async (ms) => {
      clock += ms
    },
    session: {
      async send(_method, params) {
        if (String(params?.expression || '').includes('saveDraftTranscript')) {
          early += 1
          return { result: { value: { applied: early === 1 } } }
        }
        return { result: { value: { performance: { usedBytes: 1 } } } }
      }
    },
    deps: {
      directChildren: () => [],
      sampleProcess: () => ({ rssBytes: 1000, cpuPercent: 0 }),
      sampleOwnedHandles: () => 1,
      sampleOwnedEndpoints: () => []
    }
  }
  await driveCase('M1', earlyCtx)
  assert.ok(earlyCtx.draftSaves.length >= 2)
  assert.equal(earlyCtx.draftSaves[1].applied, false)
  let late = 0
  let lateClock = 0
  const lateCtx = {
    ...earlyCtx,
    wallMs: 530_000,
    samples: [],
    handles: [],
    heap: [],
    leaks: {},
    draftSaves: [],
    now: () => lateClock,
    sleep: async (ms) => {
      lateClock += ms
    },
    session: {
      async send(_method, params) {
        if (String(params?.expression || '').includes('saveDraftTranscript')) {
          late += 1
          return { result: { value: { applied: late === 1 || late > 3 } } }
        }
        return { result: { value: { performance: { usedBytes: 1 } } } }
      }
    }
  }
  await assert.rejects(() => driveCase('M1', lateCtx), (error) => error.code === 'STRESS_FAIL')
  assert.ok(lateCtx.draftSaves.length >= DRAFT_FAIL_MIN_SAVES)
})

test('H-10 RESULT.md is updated when the app stop fails', async () => {
  const out = mkdtempSync(join(tmpdir(), 'metis-h10-'))
  const child = { pid: 42, exitCode: null, signalCode: null, stdout: { on() {} }, stderr: { on() {} } }
  const trace = {}
  let clock = 0
  try {
    await assert.rejects(
      () =>
        liveCase({
          id: 'M1',
          wallMs: 1_000,
          options: { port: 9461, seed: 's', devtoolsOk: false, appCommit: 'abc' },
          target: { command: '/tmp/Metis', argsApp: null, cwd: '/tmp', kind: 'app', appPath: '/tmp/Metis.app' },
          outDir: out,
          signal: new AbortController().signal,
          parentEnv: { PATH: '/usr/bin' },
          trace,
          io: {
            now: () => clock,
            sleep: async (ms) => {
              clock += ms
            },
            listenPids: () => [],
            spawnApp: () => child,
            startEnergySampler: () => null,
            ensureFree: () => {},
            connectCdp: async () => ({
              async send() {
                return { result: { value: { coach: true, applied: true } } }
              },
              close() {}
            }),
            stopLaunched: async () => {
              throw Object.assign(new Error('stop failed'), { code: 'STRESS_PID' })
            },
            deps: {
              directChildren: () => [],
              sampleProcess: () => ({ rssBytes: 1000, cpuPercent: 0 }),
              sampleOwnedHandles: () => 1,
              sampleOwnedEndpoints: () => []
            }
          }
        }),
      (error) => error.code === 'STRESS_PID'
    )
    const result = readFileSync(join(out, 'M1', 'RESULT.md'), 'utf8')
    assert.match(result, /infra-error/)
    assert.equal(result.includes('M1-partial'), false)
  } finally {
    if (trace.profile) rmSync(trace.profile, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})

test('M-14 env.json keeps free GiB and devtools saves raw per-phase leaks and footprint', async () => {
  const captured = environmentCapture({ freeBytes: 9 * 1024 ** 3, allowUnsafeKeystore: false }, 'commit', () => 'not captured')
  assert.equal(captured.freeGiB, 9)
  const out = mkdtempSync(join(tmpdir(), 'metis-m14-'))
  let clock = 0
  const child = { pid: 42, exitCode: null, signalCode: null, stdout: { on() {} }, stderr: { on() {} } }
  try {
    await liveCase({
      id: 'M1',
      wallMs: 1_000,
      options: {
        port: 9461,
        seed: 's',
        devtoolsOk: true,
        appCommit: 'abc',
        toolExec: (command) => (command === 'leaks' ? '4 leaks raw-leaks-body\n' : 'raw-footprint-body\n')
      },
      target: { command: '/tmp/Metis', argsApp: null, cwd: '/tmp', kind: 'app', appPath: '/tmp/Metis.app' },
      outDir: out,
      signal: new AbortController().signal,
      parentEnv: { PATH: '/usr/bin' },
      io: {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms
        },
        listenPids: () => [],
        spawnApp: () => child,
        startEnergySampler: () => null,
        ensureFree: () => {},
        connectCdp: async () => ({
          async send() {
            return { result: { value: { coach: true, applied: true, performance: { usedBytes: 10 } } } }
          },
          close() {}
        }),
        stopLaunched: async () => {
          child.exitCode = 0
        },
        deps: {
          directChildren: () => [],
          sampleProcess: () => ({ rssBytes: 1000, cpuPercent: 0 }),
          sampleOwnedHandles: () => 1,
          sampleOwnedEndpoints: () => []
        }
      }
    })
    assert.match(readFileSync(join(out, 'M1', 'leaks-t0.txt'), 'utf8'), /raw-leaks-body/)
    assert.match(readFileSync(join(out, 'M1', 'footprint-end.txt'), 'utf8'), /raw-footprint-body/)
    assert.match(readFileSync(join(out, 'M1', 'leaks-end.txt'), 'utf8'), /4 leaks/)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('H-short-soak 10m mode is not a dry-run exit', () => {
  const options = parseArgs(['--short-soak', '10m'])
  assert.equal(options.shortSoakMs, 10 * 60 * 1000)
  const scenario = scenarioFromOutcome('M1', {
    outcome: 'completed',
    attempt: 1,
    result: { evaluation: { status: 'pass', ok: true, reasons: [], metrics: {} } }
  }, { started: 0, capMs: options.shortSoakMs, commit: 'abc', dryRun: false, partial: true, shortSoak: true, producedSamples: true })
  assert.equal(scenario.m1Complete, false)
  assert.equal(scenario.shortSoak, true)
  assert.equal(exitCode([scenario], { dryRun: false }), 5)
})
