#!/usr/bin/env node
/**
 * Metis desktop stress harness (Hammer pack M1-M8).
 *
 * Live runs are for macOS, against one packaged .app or one unpackaged electron-vite build.
 * --dry-run executes the same guards, stimulus and evaluators on synthetic samples and does not
 * launch an app. It is the path that runs on Linux.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASES, CASE_ORDER, evaluateCase, isM1Idle, silenceWav, synthesizeCase, synthesizeM1, syntheticSegments } from './evaluate.mjs'
import {
  assertFreeBytes,
  assertNoOtherMetisInstances,
  resolvePort,
  runWithForgeTimeout,
  stressError
} from './guards.mjs'
import {
  buildChildEnv,
  createIsolatedProfile,
  deleteIsolatedProfile,
  directChildren,
  hashFile,
  launchArgs,
  lookupProcess,
  parseTopSample,
  readFreeBytes,
  resolveTarget,
  sampleEndpoints,
  sampleHandleCount,
  sampleProcess,
  spawnApp,
  startEnergySampler,
  stopLaunched,
  toolText
} from './launch.mjs'
import { connectCdp, pageProbeExpression, readHeap, saveDraftExpression } from './cdp.mjs'
import { OwnedSet, signalOwned } from './guards.mjs'
import { publishStatus, writeCaseDir, writeReport } from './report.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_METIS = join(HERE, '..', '..')
export const PACK_SHA256 = 'b025a90570b4bea41f5e8709b8adcb57fef23c118219e4ad5d037527ee7e2865'
export const PREREQUISITE = '514c24b9709f603daed313ab0f88ca4288e068b9'
export const SHORT_SOAK_DEFAULT_MS = 10 * 60 * 1000

const HELP = `Metis desktop stress harness

  npm run stress:mac -- --app /absolute/path/to/Metis.app --out "$TMPDIR/metis-stress-results"
  npm run stress:mac -- --unpacked /absolute/path/to/resources/metis --out "$TMPDIR/metis-stress-results"
  npm run stress:mac -- --dry-run --out "$TMPDIR/metis-stress-dry-run"

Options:
  --app <Metis.app>     Packaged app. Refuses /Applications, ~/Developer/Metis* and ~/dev/*
  --unpacked [root]     electron-vite build. Defaults to resources/metis
  --port <9461|9462>    Remote debugging port. Default 9461. 9334, 9341-9342 and 9351-9354 are refused
  --cases M1            Cases to run. Default M1 through M8. M8 is sampled during M1
  --short-soak [10m]    Bounded smoke. Default 10 minutes. Not M1-complete
  --out <dir>           Evidence directory. Default: a new directory under the temp dir
  --seed <text>         Fixture seed. Default metis-stress-v1
  --dry-run             Do not launch an app. Works on Linux. Results are DRY_RUN, not passes
  --help
`

export function parseArgs(argv) {
  const options = {
    dryRun: false,
    help: false,
    port: undefined,
    app: null,
    unpacked: null,
    out: null,
    cases: [...CASE_ORDER],
    seed: 'metis-stress-v1',
    shortSoakMs: null
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = argv[index + 1]
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--app') {
      options.app = required(next, '--app')
      index += 1
    } else if (arg === '--unpacked') {
      if (next && !next.startsWith('--')) {
        options.unpacked = next
        index += 1
      } else options.unpacked = true
    } else if (arg === '--port') {
      options.port = required(next, '--port')
      index += 1
    } else if (arg === '--out') {
      options.out = required(next, '--out')
      index += 1
    } else if (arg === '--seed') {
      options.seed = required(next, '--seed')
      index += 1
    } else if (arg === '--cases' || arg === '--case') {
      options.cases = required(next, arg)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      index += 1
    } else if (arg === '--short-soak') {
      if (next && !next.startsWith('--')) {
        options.shortSoakMs = parseDuration(next)
        index += 1
      } else options.shortSoakMs = SHORT_SOAK_DEFAULT_MS
    } else throw stressError('STRESS_USAGE', `unknown argument ${arg}`)
  }
  for (const id of options.cases) {
    if (!CASE_ORDER.includes(id)) throw stressError('STRESS_USAGE', `unknown case ${id}`)
  }
  return options
}

function required(value, flag) {
  if (!value || value.startsWith('--')) throw stressError('STRESS_USAGE', `${flag} needs a value`)
  return value
}

export function parseDuration(value) {
  const match = String(value).trim().match(/^(\d+)(ms|s|m)?$/)
  if (!match) throw stressError('STRESS_USAGE', `duration ${value} is not Nm, Ns, or milliseconds`)
  const count = Number(match[1])
  const unit = match[2] || 'ms'
  const ms = unit === 'm' ? count * 60 * 1000 : unit === 's' ? count * 1000 : count
  if (!Number.isSafeInteger(ms) || ms <= 0) throw stressError('STRESS_USAGE', `duration ${value} is not a positive length`)
  return ms
}

export function wallFor(id, options) {
  const full = id === 'M8' ? CASES.M1.wallMs : CASES[id].wallMs
  if (!options?.shortSoakMs) return full
  return Math.min(full, options.shortSoakMs)
}

function sourceCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: HERE, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

function packageVersion() {
  try {
    return JSON.parse(readFileSync(join(REPO_METIS, 'package.json'), 'utf8')).version
  } catch {
    return null
  }
}

function caseExtras(id, observation) {
  if (id === 'M1') {
    return {
      metrics: observation.samples || [],
      metricHeaders: ['tMs', 'rssBytes', 'helperRssBytes', 'cpuPercent', 'energyImpact', 'idle', 'gapMs', 'unresponsiveMs'],
      handles: observation.handles || [],
      energy: energyCsv(observation.samples || [])
    }
  }
  if (id === 'M8') {
    return {
      metrics: [{ tMs: 0, rssBytes: observation.peakRssBytes, cpuPercent: observation.idleCpuPercent, energyImpact: observation.idleEnergyImpact }],
      metricHeaders: ['tMs', 'rssBytes', 'cpuPercent', 'energyImpact'],
      handles: [],
      energy: `tMs,cpuPercent,energyImpact,idle\n0,${observation.idleCpuPercent},${observation.idleEnergyImpact},true\n`
    }
  }
  return {
    metrics: [{ tMs: 0, rssBytes: observation.peakRssBytes ?? '' }],
    metricHeaders: ['tMs', 'rssBytes'],
    handles: [],
    energy: null
  }
}

function energyCsv(samples) {
  const lines = ['tMs,cpuPercent,energyImpact,idle']
  for (const sample of samples) lines.push(`${sample.tMs},${sample.cpuPercent},${sample.energyImpact},${sample.idle}`)
  return `${lines.join('\n')}\n`
}

function selectOrder(cases) {
  return CASE_ORDER.filter((id) => cases.includes(id))
}

export async function runDry(options, deps = {}) {
  const outDir = options.out || join(tmpdir(), `metis-stress-out-${Date.now()}`)
  mkdirSync(outDir, { recursive: true })
  const commit = deps.sourceCommit || sourceCommit()
  const shared = {}
  const scenarios = []
  const order = selectOrder(options.cases)
  const needed = new Set(order)
  if (needed.has('M8')) needed.add('M1')
  for (const id of CASE_ORDER) {
    if (!needed.has(id)) continue
    const capMs = wallFor(id, options)
    const started = Date.now()
    const outcome = await runWithForgeTimeout(
      () => {
        if (id === 'M1' || id === 'M8') {
          if (!shared.M1) shared.M1 = synthesizeM1(options.seed, { wallMs: wallFor('M1', options) })
        }
        if (id === 'M8') {
          const observation = synthesizeCase('M8', options.seed, shared)
          return { observation, evaluation: evaluateCase('M8', observation) }
        }
        const observation = id === 'M1' ? shared.M1 : synthesizeCase(id, options.seed, shared)
        return { observation, evaluation: evaluateCase(id, observation) }
      },
      { timeoutMs: deps.dryTimeoutMs || 10_000 }
    )
    const scenario = scenarioFromOutcome(id, outcome, {
      started,
      capMs,
      commit,
      measured: false,
      dryRun: true,
      shortSoak: Boolean(options.shortSoakMs)
    })
    if (order.includes(id)) {
      scenarios.push(scenario)
      const observation = outcome.result?.observation || {}
      writeCaseDir(outDir, scenario, {
        ...caseExtras(id, observation),
        footprint: 'not-run: dry-run has no process\n',
        leaks: 'not-run: dry-run has no process\n',
        logExcerpt: 'dry-run: no app was launched and no app log was read\n',
        screenshotNote: 'dry-run: no CDP session, so no screenshot was captured\n',
        energy: caseExtras(id, observation).energy
      })
    }
  }
  const report = buildReport({ options, scenarios, commit, mode: 'dry-run', measured: false })
  writeReport(outDir, report)
  return { code: exitCode(scenarios), outDir, report }
}

function scenarioFromOutcome(id, outcome, ctx) {
  const elapsedMs = Date.now() - ctx.started
  const infra = outcome.outcome === 'infra-error'
  const blocked = outcome.outcome === 'error' && outcome.error?.code === 'STRESS_BLOCKED'
  const hardFail = outcome.outcome === 'error' && outcome.error?.code === 'STRESS_FAIL'
  const evaluation = outcome.result?.evaluation
  const status = publishStatus({
    measured: ctx.measured,
    dryRun: ctx.dryRun,
    shortSoak: ctx.shortSoak,
    evaluatorStatus: evaluation?.status,
    blocked,
    infra,
    hardFail: hardFail || (outcome.outcome === 'error' && !blocked)
  })
  let reasons = evaluation?.reasons ? [...evaluation.reasons] : []
  if (infra || (outcome.outcome === 'error' && !evaluation)) reasons = [outcome.error?.message || 'error']
  if (status === 'DRY_RUN') reasons = ['dry-run, not a measurement', ...reasons]
  if (status === 'NOT_MEASURED') reasons = ['not measured', ...(ctx.shortSoak ? ['short soak, not M1-complete'] : []), ...reasons]
  const m1Complete = (id === 'M1' || id === 'M8') && ctx.measured === true && !ctx.shortSoak && status === 'pass'
  return {
    id,
    status,
    measured: ctx.measured === true,
    m1Complete,
    shortSoak: Boolean(ctx.shortSoak),
    reasons,
    repro: status === 'fail' ? evaluation?.repro || { case: id, seed: null, round: null, timestamp: new Date().toISOString() } : null,
    metrics: evaluation?.metrics ? { ...evaluation.metrics, head: ctx.commit.slice(0, 12) } : emptyMetrics(),
    timings: { attempts: outcome.attempt, elapsedMs, capMs: ctx.capMs, timedOut: infra }
  }
}

function emptyMetrics() {
  return { peakRssBytes: null, rssGrowth: null, handleDelta: null, leaks: null, p95Ms: null, idleCpuPercent: null }
}

function buildReport({ options, scenarios, commit, mode, app = {} }) {
  return {
    schema: 'metis-stress-results-v1',
    mode,
    measured: mode === 'live',
    sourceCommit: commit,
    head: commit.slice(0, 12),
    prerequisite: PREREQUISITE,
    packSha256: PACK_SHA256,
    seed: options.seed,
    port: resolvePort(options.port),
    shortSoak: options.shortSoakMs ? { ms: options.shortSoakMs, m1Complete: false, label: 'short-soak, not M1-complete' } : null,
    app: {
      kind: app.kind || null,
      path: app.path || null,
      version: app.version || packageVersion(),
      executableSha256: app.executableSha256 || null
    },
    scenarios
  }
}

function exitCode(scenarios) {
  if (scenarios.some((scenario) => scenario.status === 'infra-error')) return 2
  if (scenarios.some((scenario) => scenario.status === 'fail' || scenario.status === 'blocked')) return 1
  return 0
}

export async function runLive(options, deps = {}) {
  const platform = deps.platform || process.platform
  const home = deps.home || homedir()
  if (platform !== 'darwin') {
    throw stressError('STRESS_HOST', 'A live stress run launches Metis on macOS. Re-run with --dry-run on this host.')
  }
  const target = resolveTarget({
    app: options.app,
    unpacked: options.unpacked,
    repoRoot: REPO_METIS,
    home,
    platform
  })
  if (target.kind === 'unpacked' && target.main && !existsSync(target.main)) {
    throw stressError('STRESS_PATH', `unpackaged build is missing ${target.main}. Run npm run build first.`)
  }
  const exec = deps.execFileSync || execFileSync
  const ps = exec('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5_000 })
  assertNoOtherMetisInstances(ps, new Set([process.pid, process.ppid].filter(Boolean)))
  const outDir = options.out || join(tmpdir(), `metis-stress-out-${Date.now()}`)
  mkdirSync(outDir, { recursive: true })
  const commit = deps.sourceCommit || sourceCommit()
  const scenarios = []
  const order = selectOrder(options.cases)
  const runIds = order.includes('M8') ? [...new Set([...order.filter((id) => id !== 'M8'), 'M1'])] : order
  let m1Observation = null
  for (const id of CASE_ORDER) {
    if (!runIds.includes(id) && !(id === 'M1' && order.includes('M8'))) continue
    if (!order.includes(id) && id !== 'M1') continue
    const capMs = wallFor(id, options)
    const started = Date.now()
    const outcome = await runWithForgeTimeout(
      ({ signal, attempt }) =>
        liveCase({
          id,
          options,
          target,
          home,
          outDir,
          attempt,
          signal,
          wallMs: capMs,
          parentEnv: deps.env || process.env
        }),
      { timeoutMs: capMs + 30_000 }
    )
    if (id === 'M1' && outcome.result?.observation) m1Observation = outcome.result.observation
    if (!order.includes(id)) continue
    scenarios.push(
      scenarioFromOutcome(id, outcome, {
        started,
        capMs,
        commit,
        measured: true,
        dryRun: false,
        shortSoak: Boolean(options.shortSoakMs)
      })
    )
  }
  if (order.includes('M8')) {
    const started = Date.now()
    const capMs = wallFor('M8', options)
    const observation = m1Observation ? liveM8(m1Observation) : null
    const outcome = observation
      ? { outcome: 'completed', attempt: 1, result: { observation, evaluation: evaluateCase('M8', observation) } }
      : { outcome: 'error', attempt: 1, error: stressError('STRESS_BLOCKED', 'M8 is sampled during M1, and M1 did not produce samples') }
    scenarios.push(
      scenarioFromOutcome('M8', outcome, {
        started,
        capMs,
        commit,
        measured: true,
        dryRun: false,
        shortSoak: Boolean(options.shortSoakMs)
      })
    )
  }
  const ordered = selectOrder(options.cases).map((id) => scenarios.find((scenario) => scenario.id === id)).filter(Boolean)
  const report = buildReport({
    options,
    scenarios: ordered,
    commit,
    mode: 'live',
    app: { kind: target.kind, path: target.appPath, executableSha256: hashFile(target.command), version: packageVersion() }
  })
  writeReport(outDir, report)
  return { code: exitCode(ordered), outDir, report }
}

function liveM8(observation) {
  const idle = (observation.samples || []).filter((sample) => sample.idle)
  const cpu = idle.reduce((sum, sample) => sum + (sample.cpuPercent || 0), 0) / (idle.length || 1)
  const energy = idle.reduce((sum, sample) => sum + (sample.energyImpact || 0), 0) / (idle.length || 1)
  return {
    id: 'M8',
    synthetic: false,
    during: 'M1',
    energyMeasured: observation.energyMeasured === true,
    idleSamples: idle.length,
    idleCpuPercent: cpu,
    idleEnergyImpact: energy,
    peakRssBytes: (observation.samples || []).reduce((peak, sample) => Math.max(peak, sample.rssBytes || 0), 0)
  }
}

async function liveCase({ id, options, target, home, outDir, signal, parentEnv, wallMs }) {
  const profile = createIsolatedProfile(tmpdir())
  const owned = new OwnedSet()
  const wavPath = join(outDir, 'fixtures', 'synthetic.wav')
  mkdirSync(join(outDir, 'fixtures'), { recursive: true })
  writeFileSync(wavPath, silenceWav())
  const args = launchArgs({ userData: profile.userData, port: resolvePort(options.port), wavPath, argsApp: target.argsApp })
  const env = buildChildEnv(parentEnv, profile)
  const child = spawnApp({ command: target.command, args, env, cwd: target.cwd })
  const launched = lookupProcess(child.pid) || { pid: child.pid, command: target.command }
  owned.add(child.pid)
  let energyChild = null
  const energyPath = join(outDir, 'fixtures', `energy-${id}.txt`)
  if (id === 'M1') {
    try {
      energyChild = startEnergySampler(child.pid, energyPath)
      if (energyChild?.pid) owned.add(energyChild.pid)
    } catch {
      energyChild = null
    }
  }
  let log = ''
  child.stdout?.on('data', (chunk) => {
    log = `${log}${chunk}`.slice(-256 * 1024)
  })
  child.stderr?.on('data', (chunk) => {
    log = `${log}${chunk}`.slice(-256 * 1024)
  })
  const samples = []
  const handles = []
  const heap = []
  const leaks = {}
  try {
    const session = await connectCdp(resolvePort(options.port), { timeoutMs: 60_000 })
    try {
      const probe = await session.send('Runtime.evaluate', { expression: pageProbeExpression(), returnByValue: true })
      const page = probe?.result?.value || {}
      if (page.osPermission) throw stressError('STRESS_BLOCKED', 'an OS permission prompt is visible; the case is blocked and was not granted')
      await driveCase(id, { session, page, options, signal, samples, handles, heap, leaks, pid: child.pid, profile, wallMs })
      if (energyChild?.pid) {
        try {
          const sampler = lookupProcess(energyChild.pid)
          const executable = sampler?.command?.split(/\s+/)[0]?.split('/').pop()
          if (sampler && executable === 'top') {
            signalOwned(energyChild.pid, 'SIGKILL', owned, (pid, sig) => process.kill(pid, sig))
          }
        } catch {
          // The sampler may already have exited. The app pid is stopped below.
        }
        try {
          const rows = parseTopSample(readFileSync(energyPath, 'utf8'), child.pid)
          const idle = samples.filter((sample) => sample.idle)
          rows.forEach((row, index) => {
            if (idle[index]) idle[index].energyImpact = row.energyImpact
          })
          if (rows.length > 0 && idle.some((sample) => sample.energyImpact > 0)) samples.energyMeasured = true
        } catch {
          // Missing top output leaves energy unmeasured, so M8 cannot pass on a guess.
        }
      }
      const shot = await importShot(session)
      const observation = observationFromLive(id, {
        samples,
        handles,
        page,
        seed: options.seed,
        heap,
        leaks,
        energyMeasured: samples.energyMeasured === true
      })
      const evaluation = evaluateCase(id, observation)
      writeCaseDir(outDir, {
        id,
        status: evaluation.status,
        measured: true,
        reasons: evaluation.reasons,
        repro: evaluation.repro,
        metrics: evaluation.metrics,
        timings: { attempts: 1, elapsedMs: 0, capMs: wallMs, timedOut: false }
      }, {
        ...caseExtras(id, observation),
        footprint: toolText('footprint', [String(child.pid)]),
        leaks: toolText('leaks', [String(child.pid)]),
        logExcerpt: log || 'no app stdout\n',
        screenshots: shot ? [{ name: 'end.png', bytes: shot }] : [],
        screenshotNote: 'CDP capture failed\n',
        energy: id === 'M1' ? caseExtras('M1', observation).energy : null
      })
      return { observation, evaluation }
    } finally {
      session.close()
    }
  } finally {
    await stopLaunched(launched, owned, {
      kill: (pid, sig) => process.kill(pid, sig),
      listChildren: (pid) => directChildren(pid),
      lookup: (pid) => lookupProcess(pid),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      isAlive: (pid) => lookupProcess(pid)?.command === launched.command
    }).catch(() => {})
    deleteIsolatedProfile(profile)
  }
}

async function importShot(session) {
  const { captureScreenshot } = await import('./cdp.mjs')
  return captureScreenshot(session).catch(() => null)
}

async function driveCase(id, ctx) {
  const spec = CASES[id]
  const deadline = Date.now() + (ctx.wallMs || spec.wallMs)
  if (id === 'M1') {
    const started = Date.now()
    ctx.leaks.t0 = parseLeakCount(toolText('leaks', [String(ctx.pid)]))
    const firstHeap = await readHeap(ctx.session).catch(() => null)
    if (firstHeap?.performance?.usedBytes) ctx.heap.push({ phase: 't0', usedBytes: firstHeap.performance.usedBytes })
    let sawWarmup = false
    while (Date.now() < deadline) {
      if (ctx.signal.aborted) throw stressError('STRESS_TIMEOUT', 'M1 aborted')
      const measured = sampleProcess(ctx.pid)
      const handleCount = sampleHandleCount(ctx.pid)
      sampleEndpoints(ctx.pid)
      const tMs = Date.now() - started
      if (measured && Number.isFinite(handleCount)) {
        ctx.samples.push({
          ...measured,
          tMs,
          helperRssBytes: 0,
          energyImpact: 0,
          idle: isM1Idle(tMs),
          gapMs: spec.sampleMs,
          unresponsiveMs: 0
        })
        ctx.handles.push({ tMs, handles: handleCount })
        if (measured.rssBytes > spec.rssCapBytes) throw stressError('STRESS_FAIL', 'RSS exceeded the case cap')
      }
      if (!sawWarmup && tMs >= spec.warmupMs) {
        sawWarmup = true
        const warmHeap = await readHeap(ctx.session).catch(() => null)
        if (warmHeap?.performance?.usedBytes) ctx.heap.push({ phase: 'warmup', usedBytes: warmHeap.performance.usedBytes })
        ctx.leaks.warmup = parseLeakCount(toolText('leaks', [String(ctx.pid)]))
      }
      if (isM1Idle(tMs)) {
        await sleep(Math.min(spec.sampleMs, Math.max(0, deadline - Date.now())))
        continue
      }
      const line = syntheticSegments(1)[0]
      await ctx.session.send('Runtime.evaluate', {
        expression: saveDraftExpression({ title: 'synthetic', mode: 'general', startedAt: 1, lines: [{ ...line, t: tMs }] }),
        awaitPromise: true,
        returnByValue: true
      }).catch(() => {})
      await sleep(Math.min(spec.sampleMs, Math.max(0, deadline - Date.now())))
    }
    const endHeap = await readHeap(ctx.session).catch(() => null)
    if (endHeap?.performance?.usedBytes) ctx.heap.push({ phase: 'end', usedBytes: endHeap.performance.usedBytes })
    ctx.leaks.end = parseLeakCount(toolText('leaks', [String(ctx.pid)]))
    return
  }
  throw stressError(
    'STRESS_BLOCKED',
    `${id} stays blocked on a live run until its product surface is confirmed. No OS permission is granted, no provider is called, and no app database is read.`
  )
}

function parseLeakCount(text) {
  const match = String(text || '').match(/(\d+)\s+leaks?\b/)
  return match ? Number(match[1]) : null
}

function observationFromLive(id, { samples, handles, page, seed, heap, leaks, energyMeasured = false }) {
  if (id !== 'M1') {
    throw stressError(
      'STRESS_BLOCKED',
      `${id} has no confirmed product surface yet. No OS permission was granted, no provider was called, and no app database was read.`
    )
  }
  return {
    id,
    seed,
    synthetic: false,
    energyMeasured,
    samples,
    handles,
    heap: heap || [],
    leaks: leaks || { t0: null, warmup: null, end: null },
    coachConfirmed: page?.coach === true
  }
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function main(argv, deps = {}) {
  const log = deps.log || ((line) => console.error(line))
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    log(error.message)
    return 2
  }
  if (options.help) {
    log(HELP)
    return 0
  }
  let port
  try {
    port = resolvePort(options.port)
    options.port = port
  } catch (error) {
    log(error.message)
    return 2
  }
  if (options.app || options.unpacked) {
    try {
      resolveTarget({
        app: options.app,
        unpacked: options.unpacked,
        repoRoot: REPO_METIS,
        home: deps.home || homedir(),
        platform: deps.platform || process.platform
      })
    } catch (error) {
      log(error.message)
      return 2
    }
  } else if (!options.dryRun) {
    log('Pass --app <Metis.app> or --unpacked <project>, or pass --dry-run.')
    return 2
  }
  try {
    const free = deps.freeBytes !== undefined ? deps.freeBytes : readFreeBytes(deps.diskPath || homedir(), deps.execFileSync || execFileSync)
    assertFreeBytes(free)
  } catch (error) {
    log(error.message)
    return 2
  }
  try {
    const result = options.dryRun ? await runDry(options, deps) : await runLive(options, deps)
    log(`${options.dryRun ? 'dry-run' : 'live'} wrote ${result.outDir}`)
    return result.code
  } catch (error) {
    log(error.message)
    return error.code === 'STRESS_BLOCKED' ? 1 : 2
  }
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invoked) {
  main(process.argv.slice(2)).then((code) => {
    process.exit(code)
  })
}
