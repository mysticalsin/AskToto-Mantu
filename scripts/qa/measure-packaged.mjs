#!/usr/bin/env node
// G90 (CAP-39): measure a packaged app produced by the hosted CI package job against scripts/qa/packaged-budgets.json and write
// one content-free JSON report bound to the exact artifact: commit, run, app.asar sha256 and (when given) installer sha256.
//
//   node scripts/qa/measure-packaged.mjs <Metis.app | Metis.exe> --out report.json [--installer <file>] [--launch]
//        [--settle-seconds 20] [--window-seconds 30] [--commit <sha>] [--require-binding]
//
// Measured always: installer bytes (when --installer is given), app.asar bytes, app tree bytes, hashes.
// Measured with --launch: cold launch to app.renderer.ready (the audit signal check-packaged-launch.mjs reads),
// idle CPU as a percent of one core over a window after a settle period, resident memory and helper count of the owned process
// tree. Windows adds the figures of measure-windows.mjs (window appearance, hidden-bar CPU, main stall, streaming).
// The app runs on a throwaway profile (ASKTOTO_USERDATA) with provider keys stripped, never real user data.
//
// A value that cannot be measured is reported NOT_MEASURED with the reason; it is never a pass and never a fail. The run fails
// on a budget breach of a measured value whose budget is enforced, or when a metric marked required was not measured.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { oneCoreCpuPercent } from './census/lib.mjs'
import { sampleTree } from './sandbox-acceptance/sampler.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const METRICS = [
  'installerBytes',
  'appAsarBytes',
  'coldLaunchMs',
  'idleCpuPercent',
  'residentMemoryBytes',
  'helperProcessCount'
]
const HEX40 = /^[0-9a-f]{40}$/
const HEX64 = /^[0-9a-f]{64}$/

export function loadBudgets(path = join(HERE, 'packaged-budgets.json')) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** The metrics a platform declares: the shared ones first, then its own. */
export function platformMetrics(budgets, platform) {
  const platformBudgets = budgets.platforms[platform]
  if (!platformBudgets) throw new Error(`no budgets declared for ${platform}`)
  return [...new Set([...METRICS, ...Object.keys(platformBudgets)])]
}

const sha256OfFile = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

function treeBytes(directory) {
  let total = 0
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) total += treeBytes(path)
    else total += lstatSync(path).size
  }
  return total
}

function fileSize(path) {
  try {
    const stat = lstatSync(path)
    return stat.isFile() ? stat.size : null
  } catch {
    return null
  }
}

/** Where a packaged app keeps app.asar and the directory that is its tree. */
function layout(platform, appPath) {
  if (platform === 'darwin') return { tree: appPath, asar: join(appPath, 'Contents', 'Resources', 'app.asar') }
  const tree = appPath.toLowerCase().endsWith('.exe') ? dirname(appPath) : appPath
  return { tree, asar: join(tree, 'resources', 'app.asar') }
}

/** @param {{ platform: string, appPath: string, installerPath?: string }} args @returns {Record<string, any>} */
export function measureSizes({ platform, appPath, installerPath }) {
  const { tree, asar } = layout(platform, appPath)
  const asarBytes = fileSize(asar)
  const installerBytes = installerPath ? fileSize(installerPath) : null
  let appTreeBytes = null
  try {
    appTreeBytes = treeBytes(tree)
  } catch {
    appTreeBytes = null
  }
  return {
    installerBytes:
      installerBytes === null
        ? {
            notMeasured: installerPath ? 'the installer file could not be read' : 'no installer was given (--installer)'
          }
        : { value: installerBytes },
    appAsarBytes:
      asarBytes === null ? { notMeasured: 'app.asar was not found in the packaged app' } : { value: asarBytes },
    appTreeBytes,
    appAsarSha256: asarBytes === null ? null : sha256OfFile(asar),
    installerSha256: installerBytes === null ? null : sha256OfFile(installerPath)
  }
}

function allNotMeasured(reason) {
  return Object.fromEntries(
    ['coldLaunchMs', 'idleCpuPercent', 'residentMemoryBytes', 'helperProcessCount'].map((key) => [
      key,
      { notMeasured: reason }
    ])
  )
}

/** Poll the audit trail for renderer-ready. Returns the time it was seen, or the reason it never was. */
export async function waitForRendererReady({ deps, child, pollMs = 50, timeoutMs }) {
  const deadline = deps.now() + timeoutMs
  while (deps.now() < deadline) {
    if (child.exited()) return 'the app exited before the renderer signalled ready'
    if (/"event"\s*:\s*"app\.renderer\.ready"/.test(deps.readAudit())) return deps.now()
    await deps.sleep(pollMs)
  }
  return `the renderer did not signal ready within ${timeoutMs} ms`
}

/** Sample the owned tree of a running app over an idle window: CPU, peak memory, peak helper count. */
export async function sampleIdleWindow({ deps, child, windowMs, intervalMs }) {
  const none = (notMeasured) =>
    Object.fromEntries(
      ['idleCpuPercent', 'residentMemoryBytes', 'helperProcessCount'].map((key) => [key, { notMeasured }])
    )
  const samples = []
  const windowStart = deps.now()
  while (true) {
    if (child.exited()) return none('the app exited during the idle window')
    samples.push(deps.sample(child.pid))
    if (deps.now() - windowStart >= windowMs) break
    await deps.sleep(intervalMs)
  }
  // A dead app idles at zero percent, so every sample must have seen it.
  const gone = samples.filter((sample) => sample.mainAlive === false).length
  if (gone) return none(`the app process was gone in ${gone} of ${samples.length} samples`)
  const wallSeconds = (samples[samples.length - 1].wallMs - samples[0].wallMs) / 1000
  if (!(wallSeconds > 0)) return none('the idle window had no duration')
  let peakRss = null
  for (const sample of samples) {
    let total = 0
    let complete = true
    for (const process of sample.processes) {
      if (Number.isFinite(process.rssBytes)) total += process.rssBytes
      else complete = false
    }
    if (complete && (peakRss === null || total > peakRss)) peakRss = total
  }
  const peakHelpers = Math.max(...samples.map((sample) => sample.processes.filter((p) => p.kind !== 'main').length))
  return {
    idleCpuPercent: { value: oneCoreCpuPercent(samples, wallSeconds) },
    residentMemoryBytes: peakRss === null ? { notMeasured: 'no complete RSS sample was read' } : { value: peakRss },
    helperProcessCount: { value: peakHelpers }
  }
}

/**
 * Launch the app on a throwaway profile, time it to renderer-ready, then sample the owned tree over an idle window.
 * `deps` is the seam: { now, sleep, spawnApp(appPath) -> { pid, exited(), kill() }, readAudit() -> string, sample(pid) -> sample }.
 * Windows runs its own sequence over the same two steps (measure-windows.mjs).
 */
/** @param {Record<string, any>} args @returns {Promise<Record<string, any>>} */
export async function measureLaunch({
  platform,
  appPath,
  deps,
  pollMs = 50,
  settleMs = 20_000,
  windowMs = 30_000,
  intervalMs = 5_000,
  timeoutMs = 120_000
}) {
  if (!deps) return allNotMeasured('launch measurement was not requested (--launch)')
  if (platform !== 'darwin') {
    return allNotMeasured(`launch measurement is not available on ${platform}: no headless process sampler there`)
  }
  const child = deps.spawnApp(appPath)
  try {
    const spawnedAt = deps.now()
    const readyAt = await waitForRendererReady({ deps, child, pollMs, timeoutMs })
    if (typeof readyAt === 'string') return allNotMeasured(readyAt)
    await deps.sleep(settleMs)
    return {
      coldLaunchMs: { value: readyAt - spawnedAt },
      ...(await sampleIdleWindow({ deps, child, windowMs, intervalMs }))
    }
  } finally {
    child.kill()
  }
}

/** Compare measurements with the platform's budgets. Fails only on an enforced, measured breach. */
export function evaluate(budgets, platform, /** @type {Record<string, any>} */ measurements) {
  const platformBudgets = budgets.platforms[platform]
  if (!platformBudgets) throw new Error(`no budgets declared for ${platform}`)
  /** @type {Record<string, any>} */
  const metrics = {}
  /** @type {string[]} */
  const notMeasured = []
  /** @type {string[]} */
  const missing = []
  let verdict = 'PASS'
  for (const key of platformMetrics(budgets, platform)) {
    const budget = platformBudgets[key]
    const measured = measurements[key]
    if (!measured || measured.value === undefined || measured.value === null) {
      metrics[key] = {
        value: null,
        status: 'NOT_MEASURED',
        reason: measured?.notMeasured ?? 'the metric was not measured'
      }
      notMeasured.push(key)
      if (budget.required) {
        missing.push(key)
        verdict = 'FAIL'
      }
    } else if (measured.value <= budget.max) {
      metrics[key] = { value: measured.value, status: 'PASS' }
    } else if (budget.enforced === false && !(measured.value > budget.failAbove)) {
      metrics[key] = { value: measured.value, status: 'OVER_BUDGET_REPORT_ONLY' }
    } else {
      metrics[key] = { value: measured.value, status: 'FAIL' }
      verdict = 'FAIL'
    }
  }
  return { verdict, metrics, notMeasured, missing }
}

/** Commit, run and artifact hashes. Hashes and ids only. */
/** @param {{ env?: Record<string, string | undefined>, commit?: string, appAsarSha256?: string | null, installerSha256?: string | null }} args @returns {Record<string, any>} */
export function resolveBinding({ env = {}, commit = undefined, appAsarSha256 = null, installerSha256 = null }) {
  const problems = []
  const resolvedCommit = commit ?? env.GITHUB_SHA
  if (!HEX40.test(resolvedCommit ?? '')) problems.push('the commit is missing or not 40 lowercase hex characters')
  if (!HEX64.test(appAsarSha256 ?? '')) problems.push('the app.asar sha256 could not be computed')
  if (problems.length) return { ok: false, problems }
  const hosted = env.GITHUB_ACTIONS === 'true' || (env.GITHUB_RUN_ID !== undefined && commit === undefined)
  return {
    ok: true,
    commit: resolvedCommit,
    run: hosted
      ? { kind: 'hosted', id: env.GITHUB_RUN_ID ?? null, attempt: env.GITHUB_RUN_ATTEMPT ?? null }
      : { kind: 'local' },
    appAsarSha256,
    installerSha256: installerSha256 ?? null
  }
}

const leaf = (path) => String(path).split(/[\\/]/).filter(Boolean).pop() ?? ''

/** @param {Record<string, any>} args @returns {Record<string, any>} */
export function buildReport({
  platform,
  arch,
  host,
  appPath,
  installerPath = undefined,
  binding,
  evaluation,
  budgets,
  appTreeBytes = null
}) {
  const platformBudgets = budgets.platforms[platform]
  /** @type {Record<string, any>} */
  const metrics = {}
  for (const key of platformMetrics(budgets, platform)) {
    const { max, basis, enforced = true, failAbove, label } = platformBudgets[key]
    const budget = { max, basis, enforced, ...(failAbove ? { failAbove } : {}) }
    metrics[key] = { ...evaluation.metrics[key], budget, ...(label ? { label } : {}) }
  }
  return {
    schema: 1,
    platform,
    arch,
    host,
    app: leaf(appPath),
    installer: installerPath ? leaf(installerPath) : null,
    appTreeBytes,
    binding,
    verdict: evaluation.verdict,
    notMeasured: evaluation.notMeasured,
    metrics
  }
}

function productionDeps(appPath) {
  const profile = mkdtempSync(join(tmpdir(), 'metis-measure-'))
  const auditLog = join(profile, 'logs', 'audit.log')
  let proc = null
  let exitedFlag = false
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    spawnApp: () => {
      const env = { ...process.env, ASKTOTO_USERDATA: profile }
      for (const key of Object.keys(env)) if (/_API_KEY$/i.test(key)) delete env[key]
      proc = spawn(join(appPath, 'Contents', 'MacOS', basename(appPath, '.app')), [], {
        stdio: 'ignore',
        detached: true,
        env
      })
      proc.once('exit', () => (exitedFlag = true))
      proc.once('error', () => (exitedFlag = true))
      return {
        pid: proc.pid,
        exited: () => exitedFlag,
        kill: () => {
          try {
            if (Number.isInteger(proc?.pid)) process.kill(-proc.pid, 'SIGKILL')
          } catch {}
          try {
            rmSync(profile, { recursive: true, force: true })
          } catch {}
        }
      }
    },
    readAudit: () => {
      try {
        return existsSync(auditLog) ? readFileSync(auditLog, 'utf8') : ''
      } catch {
        return ''
      }
    },
    sample: (pid) => sampleTree({ mainPid: pid, installRoot: appPath, platform: 'darwin' })
  }
}

function parseArgs(argv) {
  const args = { _: [], flags: new Set(), values: {} }
  const valued = new Set(['--out', '--installer', '--settle-seconds', '--window-seconds', '--commit', '--platform'])
  for (let i = 0; i < argv.length; i++) {
    if (valued.has(argv[i])) args.values[argv[i]] = argv[++i]
    else if (argv[i].startsWith('--')) args.flags.add(argv[i])
    else args._.push(argv[i])
  }
  return args
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv)
  const appPath = args._[0]
  const out = args.values['--out']
  if (!appPath || !out) {
    console.error(
      'usage: node scripts/qa/measure-packaged.mjs <app> --out <report.json> [--installer <file>] [--launch] [--require-binding]'
    )
    return 2
  }
  if (!existsSync(appPath)) {
    console.error(`[measure-packaged] no such app: ${leaf(appPath)}`)
    return 2
  }
  const platform = args.values['--platform'] ?? process.platform
  const budgets = loadBudgets()
  const installerPath = args.values['--installer']
  const sizes = measureSizes({ platform, appPath, installerPath })
  const settleMs = Number(args.values['--settle-seconds'] ?? 20) * 1000
  const windowMs = Number(args.values['--window-seconds'] ?? 30) * 1000
  const launched = args.flags.has('--launch')
  // Loaded on demand: measure-windows.mjs imports the sampling steps from this file.
  const launch =
    launched && platform === 'win32'
      ? await (await import('./measure-windows.mjs')).measureWindows({ exe: resolve(appPath), settleMs, windowMs, env })
      : await measureLaunch({
          platform,
          appPath,
          deps: launched && platform === 'darwin' ? productionDeps(appPath) : undefined,
          settleMs,
          windowMs
        })
  const evaluation = evaluate(budgets, platform, { ...sizes, ...launch })
  const binding = resolveBinding({
    env,
    commit: args.values['--commit'],
    appAsarSha256: sizes.appAsarSha256,
    installerSha256: sizes.installerSha256
  })
  const report = buildReport({
    platform,
    arch: process.arch,
    host: env.RUNNER_OS ?? process.platform,
    appPath,
    installerPath,
    binding,
    evaluation,
    budgets,
    appTreeBytes: sizes.appTreeBytes
  })
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
  for (const key of Object.keys(report.metrics)) {
    const m = report.metrics[key]
    console.log(
      `[measure-packaged] ${key}${m.label ? ` (${m.label})` : ''}: ${m.status}${m.value === null ? ` (${m.reason})` : ` ${m.value} (max ${m.budget.max}, ${m.budget.basis})`}`
    )
  }
  if (!binding.ok && args.flags.has('--require-binding')) {
    console.error(`[measure-packaged] FAIL: report is not bound to the artifact: ${binding.problems.join('; ')}`)
    return 1
  }
  if (env.GITHUB_STEP_SUMMARY) {
    const { summaryMarkdown } = await import('./measure-windows.mjs')
    appendFileSync(env.GITHUB_STEP_SUMMARY, summaryMarkdown(report))
  }
  if (evaluation.missing.length) {
    console.error(`[measure-packaged] FAIL: not measured, although it must be: ${evaluation.missing.join(', ')}`)
    return 1
  }
  if (report.verdict === 'FAIL') {
    console.error('[measure-packaged] FAIL: an enforced budget was breached')
    return 1
  }
  console.log(`[measure-packaged] ${report.verdict}`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code))
}
