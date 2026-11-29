import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * A file regresses only when it is both twice as slow and more than five seconds slower.
 * That is the 2× + 5s rule from docs/100x-plan.md G01: runner variance of ~1.4× must not
 * fail the build, and a 1s file that becomes 2.1s is noise. Windows runners vary more,
 * so that lane uses 3× and +15s.
 *
 * @param {number} baselineMs
 * @param {number} actualMs
 * @param {{ factor?: number, extraMs?: number }} [limits]
 */
export function timingRegression(baselineMs, actualMs, limits = {}) {
  if (!Number.isFinite(baselineMs) || baselineMs < 0) return null
  if (!Number.isFinite(actualMs)) {
    return { baselineMs, actualMs, reason: 'actual duration is not a number' }
  }
  const factor = limits.factor ?? 2
  const extraMs = limits.extraMs ?? 5000
  const grew = actualMs - baselineMs
  if (actualMs > baselineMs * factor && grew > extraMs) {
    return { baselineMs, actualMs, grewMs: grew, reason: `slower than ${factor}x and +${extraMs}ms` }
  }
  return null
}

/**
 * @param {Record<string, number>} baselineFiles
 * @param {Record<string, number>} actualFiles
 * @param {{ factor?: number, extraMs?: number }} [limits]
 */
export function compareLane(baselineFiles, actualFiles, limits) {
  /** @type {Array<{ file: string, baselineMs: number, actualMs: number, grewMs: number, reason: string }>} */
  const regressions = []
  const baseline = baselineFiles ?? {}
  const actual = actualFiles ?? {}
  for (const [file, baselineMs] of Object.entries(baseline)) {
    if (!Object.prototype.hasOwnProperty.call(actual, file)) continue
    const hit = timingRegression(baselineMs, actual[file], limits)
    if (hit) regressions.push({ file, ...hit })
  }
  const actualValues = Object.values(actual)
  const baselineValues = Object.values(baseline)
  const recordedNothing =
    actualValues.length > 10 &&
    actualValues.every((ms) => ms === 0) &&
    baselineValues.some((ms) => ms > 1000)
  return { regressions, recordedNothing }
}

/**
 * @param {{ mainBytes?: number, preloadBytes?: number, rendererBytes?: number }} baseline
 * @param {{ mainBytes?: number, preloadBytes?: number, rendererBytes?: number }} actual
 */
export function compareBundles(baseline, actual) {
  /** @type {string[]} */
  const failures = []
  for (const key of ['mainBytes', 'preloadBytes', 'rendererBytes']) {
    const base = Number(baseline?.[key] ?? 0)
    const got = Number(actual?.[key] ?? 0)
    if (base > 0 && got === 0) failures.push(`${key} was not recorded`)
    else if (base > 0 && got > base * 2) failures.push(`${key} ${got} exceeds 2x baseline ${base}`)
  }
  return failures
}

/** @param {string} root */
export function directoryBytes(root) {
  if (!existsSync(root)) return 0
  let total = 0
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) total += directoryBytes(path)
    else if (entry.isFile()) total += statSync(path).size
  }
  return total
}

/** @param {string} outRoot */
export function bundleSizes(outRoot) {
  return {
    schema: 1,
    mainBytes: directoryBytes(join(outRoot, 'main')),
    preloadBytes: directoryBytes(join(outRoot, 'preload')),
    rendererBytes: directoryBytes(join(outRoot, 'renderer'))
  }
}

function fail(message) {
  console.error(message)
  process.exitCode = 1
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function ratchet(argv) {
  const dir = flag(argv, '--dir')
  const baselinePath = flag(argv, '--baseline')
  const runnerOs = flag(argv, '--runner-os')
  if (!dir || !baselinePath || !runnerOs) {
    fail('ratchet requires --dir, --baseline and --runner-os')
    return
  }
  const baseline = readJson(baselinePath)
  const laneBaseline = baseline.lanes?.[runnerOs]
  if (!laneBaseline) {
    fail(`no timing baseline for runner.os ${runnerOs}`)
    return
  }
  let failed = false
  for (const [lane, expected] of Object.entries(laneBaseline)) {
    const actualPath = join(dir, `${lane}.json`)
    if (!existsSync(actualPath)) {
      console.error(`missing timing artifact ${actualPath}`)
      failed = true
      continue
    }
    const actual = readJson(actualPath)
    // Windows runners vary by more than the 1.4x the 2x/+5s rule was written for.
    const limits = runnerOs === 'Windows' ? { factor: 3, extraMs: 15_000 } : undefined
    const compared = compareLane(expected.files ?? {}, actual.files ?? {}, limits)
    if (compared.recordedNothing) {
      console.error(`${lane}: reporter recorded zero durations for every file`)
      failed = true
    }
    const factor = limits?.factor ?? 2
    for (const hit of compared.regressions) {
      const line = `${lane}: ${hit.file} ${hit.actualMs}ms > ${factor}x baseline ${hit.baselineMs}ms and +${hit.grewMs}ms`
      // Windows keeps the report, but a single slow file there is runner noise.
      // A missing artifact, an all-zero report, or a bundle miss still fails the job.
      if (runnerOs === 'Windows') console.log(line)
      else {
        console.error(line)
        failed = true
      }
    }
  }
  const bundlesPath = join(dir, 'bundles.json')
  if (!existsSync(bundlesPath)) {
    console.error(`missing bundle artifact ${bundlesPath}`)
    failed = true
  } else {
    for (const message of compareBundles(baseline.bundles ?? {}, readJson(bundlesPath))) {
      console.error(message)
      failed = true
    }
  }
  if (failed) process.exitCode = 1
  else console.log(`timing ratchet passed for ${runnerOs}`)
}

function writeBundles(argv) {
  const out = flag(argv, '--out')
  const root = flag(argv, '--root') ?? 'out'
  if (!out) {
    fail('bundles requires --out')
    return
  }
  const payload = bundleSizes(root)
  mkdirSync(resolve(out, '..'), { recursive: true })
  writeFileSync(out, `${JSON.stringify(payload)}\n`)
  console.log(`bundle sizes ${JSON.stringify(payload)}`)
}

/** @param {string[]} argv @param {string} name */
function flag(argv, name) {
  const index = argv.indexOf(name)
  if (index === -1 || index + 1 >= argv.length) return undefined
  return argv[index + 1]
}

function main(argv) {
  const command = argv[2]
  if (command === 'ratchet') ratchet(argv.slice(3))
  else if (command === 'bundles') writeBundles(argv.slice(3))
  else {
    fail('usage: test-timings.mjs <ratchet|bundles>')
  }
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invoked) main(process.argv)
