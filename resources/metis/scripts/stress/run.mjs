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
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASES, CASE_ORDER, evaluateCase, isM1Idle, silenceWav, synthesizeCase, synthesizeM1, syntheticSegments } from './evaluate.mjs'
import {
  assertEvidenceDir,
  prepareEvidenceDir,
  assertFreeBytes,
  assertNoOtherMetisInstances,
  assertOutAllow,
  assertVolumesFree,
  resolvePort,
  runWithForgeTimeout,
  scrubLogText,
  stressError
} from './guards.mjs'
import {
  alignEnergy,
  assertKeystoreReady,
  buildChildEnv,
  canDeleteProfile,
  createIsolatedProfile,
  deleteIsolatedProfile,
  directChildren,
  copyLogsSnapshot,
  hashFile,
  hashTree,
  hashUnpacked,
  launchArgs,
  lookupProcess,
  lsofListenArgs,
  parseListenPids,
  parseTopSample,
  readAppVersion,
  readFreeBytes,
  resolveTarget,
  sampleEndpoints,
  sampleHandleCount,
  sampleOwnedEndpoints,
  sampleOwnedHandles,
  sampleProcess,
  spawnApp,
  startEnergySampler,
  stopEnergySampler,
  stopLaunched,
  sumRss,
  toolText
} from './launch.mjs'
import { assertListenerOwned, assertPortFree, connectCdp, pageProbeExpression, readHeap, saveDraftExpression } from './cdp.mjs'
import { OwnedSet, signalOwned } from './guards.mjs'
import { publishStatus, writeCaseDir, writeReport, writeText } from './report.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_METIS = join(HERE, '..', '..')
export const PACK_SHA256 = 'b025a90570b4bea41f5e8709b8adcb57fef23c118219e4ad5d037527ee7e2865'
export const PREREQUISITE = '514c24b9709f603daed313ab0f88ca4288e068b9'
export const SHORT_SOAK_DEFAULT_MS = 10 * 60 * 1000
export const BLOCK_BEFORE_LAUNCH = Object.freeze(['M2', 'M3', 'M4', 'M5', 'M6', 'M7'])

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
  --app-commit <sha>    Commit of the app under test. Required for a live run
  --allow-unsafe-keystore
                        Live override when the app is older than 7.1.0 and the commit is not allowlisted. Logged in env.json
  --dry-run             Do not launch an app. Works on Linux. Results are not_measured, not passes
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
    shortSoakMs: null,
    appCommit: null,
    substitute: false,
    devtoolsOk: false,
    allowUnsafeKeystore: false,
    outAllow: []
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
    } else if (arg === '--app-commit') {
      options.appCommit = required(next, arg)
      index += 1
    } else if (arg === '--substitute') options.substitute = true
    else if (arg === '--devtools-ok') options.devtoolsOk = true
    else if (arg === '--allow-unsafe-keystore') options.allowUnsafeKeystore = true
    else if (arg === '--out-allow') {
      options.outAllow.push(required(next, arg))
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
  const outDir = prepareEvidenceDir(options.out || join(tmpdir(), `metis-stress-out-${Date.now()}`))
  options.out = outDir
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
  writeFileSync(join(outDir, 'env.json'), `${JSON.stringify(environmentCapture(options, commit), null, 2)}\n`)
  writeReport(outDir, report)
  return { code: exitCode(scenarios, { dryRun: true }), outDir, report }
}

export function scenarioFromOutcome(id, outcome, ctx) {
  const elapsedMs = Date.now() - ctx.started
  const infra = outcome.outcome === 'infra-error'
  const blocked = outcome.outcome === 'error' && outcome.error?.code === 'STRESS_BLOCKED'
  const hardFail = outcome.outcome === 'error' && outcome.error?.code === 'STRESS_FAIL'
  const evaluation = outcome.result?.evaluation
  const network = outcome.error?.code === 'STRESS_NETWORK'
  const productFail = hardFail
  const otherError = outcome.outcome === 'error' && !blocked && !productFail && !network
  const status = publishStatus({
    measured: ctx.producedSamples === true,
    dryRun: ctx.dryRun,
    shortSoak: ctx.shortSoak,
    evaluatorStatus: evaluation?.status,
    blocked,
    infra: infra || network || otherError,
    network,
    hardFail: productFail,
    substitute: ctx.substitute === true,
    partial: ctx.partial === true && !productFail
  })
  let reasons = evaluation?.reasons ? [...evaluation.reasons] : []
  if ((infra || network || outcome.outcome === 'error') && !evaluation) reasons = [outcome.error?.message || 'error']
  if (status === 'not_measured') reasons = ['not measured', ...(ctx.shortSoak ? ['short soak, not M1-complete'] : []), ...reasons]
  if (ctx.partial) reasons = ['M1-partial: draft-write soak', ...reasons]
  if (id === 'M8') reasons = ['M8 derived from M1, same run', ...reasons]
  return {
    id,
    status,
    measured: ctx.producedSamples === true && status !== 'fail' && status !== 'blocked' && status !== 'infra-error',
    m1Complete: false,
    derivedFrom: id === 'M8' ? 'M1' : null,
    label: ctx.partial ? 'M1-partial' : null,
    shortSoak: Boolean(ctx.shortSoak),
    selfCheck: evaluation ? { ok: evaluation.ok, reasons: evaluation.reasons } : null,
    reasons,
    repro: status === 'fail' ? evaluation?.repro || { case: id, seed: null, round: null, timestamp: new Date().toISOString() } : null,
    metrics: evaluation?.metrics ? { ...evaluation.metrics, head: (ctx.appCommit || ctx.commit || '').slice(0, 12) } : emptyMetrics(),
    timings: { attempts: outcome.attempt, elapsedMs, capMs: ctx.capMs, timedOut: infra }
  }
}

function emptyMetrics() {
  return { peakRssBytes: null, rssGrowth: null, handleDelta: null, leaks: null, p95Ms: null, idleCpuPercent: null }
}

export function buildReport({ options, scenarios, commit, mode, app = {} }) {
  return {
    schema: 'metis-stress-results-v1',
    mode,
    measured: scenarios.some((scenario) => scenario.measured === true),
    sourceCommit: options.appCommit || null,
    harnessCommit: commit,
    head: reportHead(options, commit),
    prerequisite: PREREQUISITE,
    packSha256: PACK_SHA256,
    seed: options.seed,
    port: resolvePort(options.port),
    shortSoak: options.shortSoakMs ? { ms: options.shortSoakMs, m1Complete: false, label: 'short-soak, not M1-complete' } : null,
    app: {
      kind: app.kind || null,
      path: app.path || null,
      version: app.version || packageVersion(),
      executableSha256: app.executableSha256 || null,
      bundleSha256: app.bundleSha256 || null
    },
    scenarios
  }
}

export function environmentCapture(options, commit, exec = execFileSync) {
  const read = (command, args) => {
    if (process.platform !== 'darwin') return 'not captured'
    try {
      return exec(command, args, { encoding: 'utf8', timeout: 3_000 }).trim() || 'not captured'
    } catch {
      return 'not captured'
    }
  }
  return {
    node: process.version,
    platform: process.platform,
    tmpdir: tmpdir(),
    argv: process.argv.slice(2),
    seed: options.seed,
    harnessCommit: commit,
    appCommit: options.appCommit || null,
    macosVersion: read('sw_vers', ['-productVersion']),
    hardwareModel: read('sysctl', ['-n', 'hw.model']),
    powerSource: read('pmset', ['-g', 'batt']),
    freeGiB: Number.isFinite(options.freeBytes) ? options.freeBytes / 1024 ** 3 : null,
    allowUnsafeKeystore: options.allowUnsafeKeystore === true,
    keystoreGate: options.keystoreGate || null,
    electronLog: 'A manifest of ~/Library/Logs/asktoto is written before a live run: name, size, mtime, sha256. File contents are not copied into the evidence and nothing there is deleted. A private backup, when kept, stays outside the evidence directory.'
  }
}

export function bindStopSignals(emitter, cleanup) {
  const names = ['SIGINT', 'SIGTERM', 'SIGHUP']
  const handlers = []
  for (const name of names) {
    const handler = () => {
      Promise.resolve(cleanup(name)).catch((error) => {
        console.error(error?.message || error)
      })
    }
    emitter.on(name, handler)
    handlers.push({ name, handler })
  }
  return () => {
    for (const item of handlers) emitter.removeListener?.(item.name, item.handler)
  }
}

function reportHead(options, commit) {
  if (!options.appCommit) return 'not_measured'
  return options.appCommit.slice(0, 12)
}

export function exitCode(scenarios, { dryRun = false } = {}) {
  if (dryRun) return 4
  if (scenarios.some((scenario) => scenario.status === 'infra-error')) return 2
  if (scenarios.some((scenario) => scenario.status === 'fail' || scenario.status === 'SUBSTITUTE-FAIL')) return 1
  if (scenarios.some((scenario) => scenario.status === 'blocked')) return 3
  if (scenarios.some((scenario) => scenario.status === 'pass' && scenario.measured === true)) return 0
  if (scenarios.some((scenario) => scenario.status === 'M1-partial' && scenario.measured === true)) return 5
  return 6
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
  const version = readAppVersion(target.appPath)
  const keystoreGate = assertKeystoreReady({
    version,
    commit: options.appCommit,
    override: options.allowUnsafeKeystore === true
  })
  options.keystoreGate = keystoreGate
  const exec = deps.execFileSync || execFileSync
  const ps = exec('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5_000 })
  assertNoOtherMetisInstances(ps, new Set([process.pid, process.ppid].filter(Boolean)))
  const outDir = prepareEvidenceDir(options.out || join(tmpdir(), `metis-stress-out-${Date.now()}`))
  options.out = outDir
  const backupDir = join(dirname(outDir), `${basename(outDir)}.logs-backup`)
  copyLogsSnapshot(home, outDir, { backupDir })
  if (deps.freeBytes !== undefined) options.freeBytes = deps.freeBytes
  else {
    try { options.freeBytes = readFreeBytes(outDir, exec) } catch { options.freeBytes = null }
  }
  const commit = deps.sourceCommit || sourceCommit()
  const interrupt = new AbortController()
  const releaseRunSignals = bindStopSignals(deps.signals || process, (name) => {
    interrupt.abort(stressError('STRESS_INTERRUPTED', `interrupted by ${name}`))
  })
  const scenarios = []
  const order = selectOrder(options.cases)
  const runIds = order.includes('M8') ? [...new Set([...order.filter((id) => id !== 'M8'), 'M1'])] : order
  let m1Observation = null
  try {
  for (const id of CASE_ORDER) {
    if (!runIds.includes(id) && !(id === 'M1' && order.includes('M8'))) continue
    if (!order.includes(id) && id !== 'M1') continue
    const capMs = wallFor(id, options)
    const started = Date.now()
    if (order.includes(id) && BLOCK_BEFORE_LAUNCH.includes(id)) {
      const substitute = options.substitute === true
      const observation = substitute ? synthesizeCase(id, options.seed, {}) : null
      const evaluation = observation ? evaluateCase(id, observation) : null
      const skipped = substitute
        ? { outcome: 'completed', attempt: 1, result: { observation, evaluation } }
        : { outcome: 'error', attempt: 1, error: stressError('STRESS_BLOCKED', `${id} is blocked before launch. No app was started.`) }
      const scenario = scenarioFromOutcome(id, skipped, {
        started,
        capMs,
        commit,
        appCommit: options.appCommit,
        dryRun: false,
        substitute,
        producedSamples: false
      })
      scenarios.push(scenario)
      writeCaseDir(outDir, scenario, {
        ...caseExtras(id, observation || {}),
        footprint: 'not-run: case did not launch the app\n',
        leaks: 'not-run: case did not launch the app\n',
        logExcerpt: `${scenario.reasons.join('\n')}\n`,
        screenshotNote: 'no CDP session\n',
        energy: null
      })
      continue
    }
    const outcome = await runWithForgeTimeout(
      ({ signal, attempt }) =>
        liveCase({
          id,
          options,
          target,
          home,
          outDir,
          attempt,
          signal: AbortSignal.any([signal, interrupt.signal]),
          wallMs: capMs,
          parentEnv: deps.env || process.env,
          io: deps.io || {},
          trace: deps.trace || null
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
        appCommit: options.appCommit,
        dryRun: false,
        partial: id === 'M1',
        shortSoak: Boolean(options.shortSoakMs),
        producedSamples: Boolean(outcome.result?.observation?.samples?.length)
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
    const m8 = scenarioFromOutcome('M8', outcome, {
        started,
        capMs,
        commit,
        appCommit: options.appCommit,
        dryRun: false,
        partial: true,
        shortSoak: Boolean(options.shortSoakMs),
        producedSamples: Boolean(observation?.samples?.length || observation?.idleSamples)
      })
    scenarios.push(m8)
    writeCaseDir(outDir, m8, {
      metrics: observation?.samples || [{ tMs: 0, rssBytes: observation?.peakRssBytes, cpuPercent: observation?.idleCpuPercent, energyImpact: observation?.idleEnergyImpact }],
      metricHeaders: ['tMs', 'rssBytes', 'cpuPercent', 'energyImpact'],
      handles: [],
      footprint: 'derived from M1; footprint was not run again\n',
      leaks: 'derived from M1; leaks were not run again\n',
      logExcerpt: 'M8 derived from M1, same run\n',
      screenshotNote: 'M8 uses the M1 session\n',
      energy: observation ? `tMs,cpuPercent,energyImpact,idle\n0,${observation.idleCpuPercent},${observation.idleEnergyImpact},true\n` : null
    })
  }
  const ordered = selectOrder(options.cases).map((id) => scenarios.find((scenario) => scenario.id === id)).filter(Boolean)
  const report = buildReport({
    options,
    scenarios: ordered,
    commit,
    mode: 'live',
    app: {
      kind: target.kind,
      path: target.appPath,
      executableSha256: hashFile(target.command),
      bundleSha256: target.kind === 'app' ? hashTree(join(target.appPath, 'Contents')) : hashUnpacked(target.appPath),
      version: readAppVersion(target.appPath) || packageVersion()
    }
  })
  writeFileSync(join(outDir, 'env.json'), `${JSON.stringify(environmentCapture(options, commit, deps.execFileSync || execFileSync), null, 2)}\n`)
  writeReport(outDir, report)
  return { code: exitCode(ordered), outDir, report }
  } finally {
    releaseRunSignals()
  }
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

export async function liveCase({ id, options, target, home, outDir, signal, parentEnv, wallMs, io = {}, signals = null, trace = null }) {
  const profile = createIsolatedProfile(tmpdir())
  if (trace) trace.profile = profile.root
  const owned = new OwnedSet()
  const wavPath = join(outDir, 'fixtures', 'synthetic.wav')
  mkdirSync(join(outDir, 'fixtures'), { recursive: true })
  writeFileSync(wavPath, silenceWav())
  const port = resolvePort(options.port)
  assertPortFree((io.listenPids || listenPids)(port), port)
  const args = launchArgs({ userData: profile.userData, port, wavPath, argsApp: target.argsApp })
  const env = buildChildEnv(parentEnv, profile)
  const child = (io.spawnApp || spawnApp)({ command: target.command, args, env, cwd: target.cwd })
  if (!Number.isInteger(child.pid) || child.pid <= 0) {
    throw stressError('STRESS_PID', 'launch did not return a pid from the child handle')
  }
  const launched = { pid: child.pid, command: target.command, startedAt: Date.now(), fromHandle: true }
  owned.add(child.pid)
  const releaseSignals = signals
    ? bindStopSignals(signals, async (name) => {
        console.error(`${name}: stopping owned pid ${child.pid}`)
        for (const pid of owned.pids) {
          try { (io.kill || ((next, sig) => process.kill(next, sig)))(pid, 'SIGTERM') } catch (error) {
            if (error?.code !== 'ESRCH') throw error
          }
        }
      })
    : () => {}
  let energyChild = null
  const energyPath = join(outDir, 'fixtures', `energy-${id}.txt`)
  if (id === 'M1') {
    try {
      let extra = []
      try {
        extra = (io.deps?.directChildren || directChildren)(child.pid).map((row) => row.pid)
      } catch {
        extra = []
      }
      energyChild = (io.startEnergySampler || startEnergySampler)([child.pid, ...extra], energyPath)
      const samplers = energyChild?.children?.length ? energyChild.children : energyChild ? [energyChild] : []
      for (const sampler of samplers) if (sampler?.pid) owned.add(sampler.pid)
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
  const tracked = []
  try {
    const session = await (io.connectCdp || connectCdp)(port, {
        timeoutMs: 60_000,
        listenerPids: io.listenPids ? [launched.pid] : await waitForListener(port, launched.pid),
        ownedPids: [launched.pid]
      })
    try {
      const probe = await session.send('Runtime.evaluate', { expression: pageProbeExpression(), returnByValue: true })
      const page = probe?.result?.value || {}
      if (page.osPermission) throw stressError('STRESS_BLOCKED', 'an OS permission prompt is visible; the case is blocked and was not granted')
      if (id === 'M1' && page.coach !== true) {
        throw stressError('STRESS_BLOCKED', 'coach is not active at start')
      }
      const runCtx = {
        session,
        page,
        options,
        signal,
        samples,
        handles,
        heap,
        leaks,
        pid: child.pid,
        profile,
        wallMs,
        tracked,
        draftSaves: [],
        now: io.now,
        epochNow: io.epochNow,
        sleep: io.sleep,
        deps: io.deps,
        ensureFree: io.ensureFree || (() => assertVolumesFree([profile.tmpRoot, outDir], (volume) => readFreeBytes(volume)))
      }
      await driveCase(id, runCtx)
      if (runCtx.phaseRaw) {
        mkdirSync(join(outDir, id), { recursive: true })
        for (const [phase, raw] of Object.entries(runCtx.phaseRaw)) {
          writeText(join(outDir, id, `leaks-${phase}.txt`), raw.leaks || '')
          writeText(join(outDir, id, `footprint-${phase}.txt`), raw.footprint || '')
        }
      }
      try {
        const parsed = energyChild?.rows?.length ? energyChild.rows : rowsFromEnergyLog(energyPath)
        const aligned = alignEnergy(samples, parsed)
        samples.splice(0, samples.length, ...aligned)
        samples.energyMeasured = parsed.length > 1
      } catch {
        samples.energyMeasured = false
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
      observation.draftSaves = runCtx.draftSaves
      const evaluation = evaluateCase(id, observation)
      const scenario = scenarioFromOutcome(id, { outcome: 'completed', attempt: 1, result: { observation, evaluation } }, {
        started: Date.now(),
        capMs: wallMs,
        commit: 'live',
        appCommit: options.appCommit,
        dryRun: false,
        partial: id === 'M1',
        producedSamples: samples.length > 0
      })
      writeCaseDir(outDir, scenario, {
        ...caseExtras(id, observation),
        footprint: nativeTool(options, 'footprint', child.pid),
        leaks: nativeTool(options, 'leaks', child.pid),
        logExcerpt: scrubLogText(log || 'no app stdout\n'),
        screenshots: shot ? [{ name: 'end.png', bytes: shot }] : [],
        screenshotNote: 'CDP capture failed\n',
        energy: id === 'M1' ? caseExtras('M1', observation).energy : null,
        heap
      })
      return { observation, evaluation, scenario }
    } catch (error) {
      writeCaseDir(outDir, {
        id,
        status: error.code === 'STRESS_BLOCKED' ? 'blocked' : error.code === 'STRESS_FAIL' ? 'fail' : 'infra-error',
        measured: false,
        reasons: [error.message],
        repro: null,
        metrics: emptyMetrics(),
        timings: { attempts: 1, elapsedMs: 0, capMs: wallMs, timedOut: false }
      }, {
        ...caseExtras(id, { samples, handles }),
        footprint: nativeTool(options, 'footprint', child.pid),
        leaks: nativeTool(options, 'leaks', child.pid),
        logExcerpt: scrubLogText(log || error.message),
        screenshotNote: 'no screenshot\n',
        energy: null
      })
      throw error
    } finally {
      session.close()
    }
  } finally {
    releaseSignals()
    let stopError = null
    try {
      if (energyChild) (io.stopEnergySampler || stopEnergySampler)(energyChild, { owned, lookup: io.lookupProcess || lookupProcess, kill: io.kill || ((pid, sig) => process.kill(pid, sig)) })
    } catch (error) {
      stopError = error
    }
    try {
      await (io.stopLaunched || stopLaunched)(launched, owned, {
        kill: io.kill || ((pid, sig) => process.kill(pid, sig)),
        listChildren: (pid) => (io.deps?.directChildren || directChildren)(pid),
        trackedChildren: [...tracked],
        lookup: (pid) => (io.lookupProcess || lookupProcess)(pid),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        handleAlive: () => child.exitCode == null && child.signalCode == null
      })
    } catch (error) {
      stopError = stopError || error
    }
    if (stopError) {
      writeText(join(outDir, id, 'RESULT.md'), `# ${id} infra-error\n\nThe app stop failed: ${stopError.message}\nThis case is infra-error.\n`)
    }
    const alive = child.exitCode == null && child.signalCode == null
    if (!canDeleteProfile({ handleAlive: alive, stopError })) {
      throw stopError || stressError('STRESS_PID', `pid ${launched.pid} is still alive; profile was not deleted`)
    }
    deleteIsolatedProfile(profile)
  }
}

async function importShot(session) {
  const { captureScreenshot } = await import('./cdp.mjs')
  return captureScreenshot(session).catch(() => null)
}

export const DRAFT_FAIL_MIN_SAVES = 100

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  if (signal.reason?.code === 'STRESS_INTERRUPTED') throw signal.reason
  throw stressError('STRESS_TIMEOUT', 'M1 aborted')
}

function rowsFromEnergyLog(path) {
  if (!existsSync(path)) return []
  const rows = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (!match) continue
    const parsed = parseTopSample(`${match[3]}\n`, Number(match[2]))
    for (const row of parsed) rows.push({ ...row, atMs: Number(match[1]), pid: Number(match[2]) })
  }
  return rows
}

export async function driveCase(id, ctx) {
  const spec = CASES[id]
  const now = () => (ctx.now ? ctx.now() : Date.now())
  const epochNow = () => (ctx.epochNow ? ctx.epochNow() : Date.now())
  const wait = (ms) => (ctx.sleep ? ctx.sleep(ms) : sleep(ms))
  const recordSleep = async (ms) => {
    const before = now()
    await wait(ms)
    ctx.prevActualSleepMs = now() - before
    throwIfAborted(ctx.signal)
  }
  const childrenOf = ctx.deps?.directChildren || directChildren
  const sample = ctx.deps?.sampleProcess || sampleProcess
  const handlesOf = ctx.deps?.sampleOwnedHandles || sampleOwnedHandles
  const endpointsOf = ctx.deps?.sampleOwnedEndpoints || sampleOwnedEndpoints
  const deadline = now() + (ctx.wallMs || spec.wallMs)
  if (id === 'M1') {
    const started = now()
    capturePhase(ctx, 't0')
    const firstHeap = await readHeap(ctx.session).catch(() => null)
    if (firstHeap?.performance?.usedBytes) ctx.heap.push({ phase: 't0', usedBytes: firstHeap.performance.usedBytes })
    let sawWarmup = false
    while (now() < deadline) {
      throwIfAborted(ctx.signal)
      if (ctx.ensureFree) ctx.ensureFree()
      const children = childrenOf(ctx.pid)
      for (const child of children) {
        const exe = basename(String(child.command || '').trim().split(/\s+/)[0] || '')
        if (exe === 'security') throw stressError('STRESS_INTERRUPTED', 'security appeared in the app process tree')
      }
      for (const child of children) {
        if (!ctx.tracked.some((row) => row.pid === child.pid)) ctx.tracked.push(child)
      }
      const main = sample(ctx.pid)
      let helperRssBytes = 0
      for (const child of children) helperRssBytes += sample(child.pid)?.rssBytes || 0
      const totalRss = (main?.rssBytes || 0) + helperRssBytes
      const ownedPids = [ctx.pid, ...children.map((child) => child.pid)]
      const handleCount = handlesOf(ownedPids)
      let lsofOk = true
      try {
        endpointsOf(ownedPids)
      } catch (error) {
        if (error.code === 'STRESS_NETWORK') throw error
        lsofOk = false
        ctx.lsofFailures = (ctx.lsofFailures || 0) + 1
        if (ctx.lsofFailures >= 3) throw stressError('STRESS_SAMPLE', 'lsof failed closed after repeated errors')
      }
      if (lsofOk) ctx.lsofFailures = 0
      const tMs = now() - started
      const gapMs = ctx.lastTick ? tMs - ctx.lastTick : 0
      const upcomingMs = Math.min(spec.sampleMs, Math.max(0, deadline - now()))
      const plannedSleepMs = ctx.prevActualSleepMs || 0
      const probeStarted = Date.now()
      await ctx.session.send('Runtime.evaluate', { expression: '1', returnByValue: true }).catch(() => null)
      const unresponsiveMs = Date.now() - probeStarted
      ctx.lastTick = tMs
      if (main && Number.isFinite(handleCount)) {
        ctx.samples.push({
          ...main,
          rssBytes: totalRss,
          tMs,
          atEpochMs: epochNow(),
          helperRssBytes,
          energyImpact: 0,
          idle: isM1Idle(tMs),
          gapMs,
          plannedSleepMs,
          unresponsiveMs
        })
        ctx.handles.push({ tMs, handles: handleCount })
        if (totalRss > spec.rssCapBytes) throw stressError('STRESS_FAIL', 'RSS exceeded the case cap')
      }
      if (!sawWarmup && tMs >= spec.warmupMs) {
        sawWarmup = true
        const warmHeap = await readHeap(ctx.session).catch(() => null)
        if (warmHeap?.performance?.usedBytes) ctx.heap.push({ phase: 'warmup', usedBytes: warmHeap.performance.usedBytes })
        capturePhase(ctx, 'warmup')
      }
      if (isM1Idle(tMs)) {
        await recordSleep(upcomingMs)
        continue
      }
      const line = syntheticSegments(1)[0]
      let applied = false
      try {
        const raw = await ctx.session.send('Runtime.evaluate', {
          expression: saveDraftExpression({ title: 'synthetic', mode: 'general', startedAt: 1, lines: [{ ...line, t: tMs }] }),
          awaitPromise: true,
          returnByValue: true
        })
        applied = raw?.result?.value?.applied === true
        ctx.draftSaves = ctx.draftSaves || []
        ctx.draftSaves.push({ tMs, applied, result: raw?.result?.value || null })
      } catch (error) {
        ctx.draftSaves = ctx.draftSaves || []
        ctx.draftSaves.push({ tMs, applied: false, result: { reason: String(error.message || error) } })
      }
      const saves = ctx.draftSaves || []
      if (saves.length === 1 && saves[0].applied !== true) {
        throw stressError('STRESS_BLOCKED', 'coach/draft API unavailable')
      }
      if (saves.length >= DRAFT_FAIL_MIN_SAVES && saves.filter((row) => row.applied !== true).length / saves.length > 0.01) {
        throw stressError('STRESS_FAIL', 'draft saves failed on more than 1% of ticks')
      }
      await recordSleep(upcomingMs)
    }
    const endHeap = await readHeap(ctx.session).catch(() => null)
    if (endHeap?.performance?.usedBytes) ctx.heap.push({ phase: 'end', usedBytes: endHeap.performance.usedBytes })
    capturePhase(ctx, 'end')
    return
  }
  if (id === 'M4') {
    const saved = []
    for (const count of [10_000, 25_000]) {
      const lines = syntheticSegments(count)
      const value = await ctx.session.send('Runtime.evaluate', {
        expression: saveDraftExpression({ title: `synthetic ${count}`, mode: 'general', startedAt: 1, lines }),
        awaitPromise: true,
        returnByValue: true
      })
      saved.push({ count, applied: value?.result?.value?.applied === true })
    }
    if (saved.some((item) => item.applied !== true)) {
      throw stressError('STRESS_BLOCKED', 'saveDraftTranscript did not accept the synthetic transcript')
    }
    ctx.m4 = saved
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

function nativeTool(options, command, pid) {
  if (command !== 'leaks' && command !== 'footprint' && command !== 'sample') {
    throw stressError('STRESS_COMMAND', `refuse host tool ${command}`)
  }
  if (!options?.devtoolsOk) {
    return 'not-run: DevTools authorization was not confirmed, so leaks, footprint and sample were not invoked\n'
  }
  return scrubLogText(toolText(command, [String(pid)], options.toolExec))
}

function capturePhase(ctx, phase) {
  if (!ctx.options?.devtoolsOk) {
    ctx.leaks[phase] = null
    return
  }
  const leaks = nativeTool(ctx.options, 'leaks', ctx.pid)
  const footprint = nativeTool(ctx.options, 'footprint', ctx.pid)
  ctx.leaks[phase] = parseLeakCount(leaks)
  ctx.phaseRaw = ctx.phaseRaw || {}
  ctx.phaseRaw[phase] = { leaks, footprint }
}

function listenPids(port) {
  try {
    return parseListenPids(execFileSync('lsof', lsofListenArgs(port), { encoding: 'utf8', timeout: 5_000 }))
  } catch (error) {
    if (error?.status === 1) return []
    throw stressError('STRESS_PORT', `could not check whether port ${port} is free`)
  }
}

async function waitForListener(port, pid) {
  const deadline = Date.now() + 60_000
  let pids = []
  while (Date.now() < deadline) {
    pids = listenPids(port)
    if (pids.includes(pid)) return pids
    if (pids.length > 0) assertListenerOwned(port, pids, [pid])
    await sleep(250)
  }
  assertListenerOwned(port, pids, [pid])
  return pids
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
    options.outAllow = options.outAllow.map((dir) => assertOutAllow(dir, { tmpRoot: tmpdir(), home: homedir() }))
    if (options.out) {
      options.out = prepareEvidenceDir(options.out)
      assertEvidenceDir(options.out, { tmpRoot: tmpdir(), allow: options.outAllow })
    }
    if (!options.dryRun && !options.appCommit) {
      throw stressError('STRESS_USAGE', 'a live run requires --app-commit <sha> for the app under test')
    }
    if (deps.freeBytes !== undefined) assertFreeBytes(deps.freeBytes)
    else assertVolumesFree([tmpdir(), options.out || tmpdir()], (volume) => readFreeBytes(volume, deps.execFileSync || execFileSync))
  } catch (error) {
    log(error.message)
    return 2
  }
  try {
    const result = options.dryRun ? await runDry(options, deps) : await runLive(options, deps)
    if (options.dryRun) log('DRY-RUN: NOT MEASURED')
    if (result.code === 5) log('RESULT: M1-PARTIAL')
    log(`${options.dryRun ? 'dry-run' : 'live'} wrote ${result.outDir}`)
    return result.code
  } catch (error) {
    log(error.message)
    return error.code === 'STRESS_BLOCKED' ? 3 : 2
  }
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invoked) {
  main(process.argv.slice(2)).then((code) => {
    process.exit(code)
  })
}
