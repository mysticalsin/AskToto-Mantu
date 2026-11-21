import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stallExceeded } from './evaluate.mjs'
import { copyLogsSnapshot, hashTree, readAppVersion, sampleEndpoints } from './launch.mjs'
import { OwnedSet, signalOwned } from './guards.mjs'
import { bindStopSignals, driveCase, exitCode, liveCase, scenarioFromOutcome } from './run.mjs'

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
    const copied = copyLogsSnapshot(home, join(root, 'evidence'))
    assert.equal(copied.deleted, false)
    assert.equal(readFileSync(join(logDir, 'main.log'), 'utf8'), 'synthetic boot\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
