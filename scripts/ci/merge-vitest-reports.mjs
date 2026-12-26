#!/usr/bin/env node
/**
 * Merges N Vitest JSON shard reports for a single OS matrix leg into one authoritative Vitest
 * JSON report suitable for `scripts/check-skipped-tests.mjs` and `scripts/ci/root-report-diagnostic.mjs`.
 *
 * Fail-closed invariants:
 * - Every expected shard must be present and valid JSON with the required integer summary counts.
 * - Every test result filename must map cleanly to one of the four repository test roots
 *   (`src/`, `intelligence/src/`, `scripts/`, `eval/`), with zero path traversal and zero duplicates
 *   across shards (case-insensitive).
 * - Cross-OS paths (Windows backslashes, macOS runner paths) are rebased onto `--workspace` so
 *   `root-report-diagnostic.mjs` can verify every reported file against the checked-out tree.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const COUNT_KEYS = [
  'numTotalTestSuites',
  'numPassedTestSuites',
  'numFailedTestSuites',
  'numPendingTestSuites',
  'numTotalTests',
  'numPassedTests',
  'numFailedTests',
  'numPendingTests',
  'numTodoTests'
]

const ROOT_RE = /(?:^|\/)((?:src|intelligence\/src|scripts|eval)\/.+\.(?:test|spec)\.tsx?)$/

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Extract the repo-relative test path from a Linux, macOS, or Windows absolute file path. */
export function normalizeRepoRelativeTestPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || /[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new Error(`Invalid test filename in shard report: ${JSON.stringify(rawPath)}`)
  }
  const posix = rawPath.replace(/\\/g, '/')
  if (posix.split('/').some((part) => part === '..')) {
    throw new Error(`Path traversal in shard test filename: ${rawPath}`)
  }
  const match = ROOT_RE.exec(posix)
  if (!match) {
    throw new Error(`Test filename is outside allowed repository roots: ${rawPath}`)
  }
  return match[1]
}

/** Merge an array of parsed Vitest JSON shard reports into a single combined report. */
export function mergeShardReports(shards, { expectedShards, workspace }) {
  if (!Number.isSafeInteger(expectedShards) || expectedShards < 1) {
    throw new Error(`expectedShards must be a positive integer, got ${expectedShards}`)
  }
  if (!Array.isArray(shards) || shards.length !== expectedShards) {
    throw new Error(`Expected ${expectedShards} shard report(s), got ${Array.isArray(shards) ? shards.length : 0}`)
  }
  if (typeof workspace !== 'string' || !workspace.trim()) {
    throw new Error('workspace path is required')
  }
  const resolvedWorkspace = resolve(workspace)
  const totals = {
    numTotalTestSuites: 0,
    numPassedTestSuites: 0,
    numFailedTestSuites: 0,
    numPendingTestSuites: 0,
    numTotalTests: 0,
    numPassedTests: 0,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0
  }
  const seenFiles = new Set()
  const mergedResults = []
  let allSucceeded = true
  let startTime = Number.POSITIVE_INFINITY
  let snapshot = null

  for (let index = 0; index < shards.length; index += 1) {
    const report = shards[index]
    if (!isRecord(report) || typeof report.success !== 'boolean' || !Array.isArray(report.testResults)) {
      throw new Error(`Shard ${index + 1} has invalid Vitest JSON report schema`)
    }
    if (report.testResults.length === 0) {
      throw new Error(`Shard ${index + 1} contains zero testResults`)
    }
    for (const key of COUNT_KEYS) {
      if (!isCount(report[key])) {
        throw new Error(`Shard ${index + 1} has invalid count field ${key}`)
      }
      totals[key] += report[key]
    }
    allSucceeded &&= report.success
    if (typeof report.startTime === 'number' && Number.isFinite(report.startTime)) {
      startTime = Math.min(startTime, report.startTime)
    }
    if (snapshot === null && isRecord(report.snapshot)) {
      snapshot = report.snapshot
    }
    for (const file of report.testResults) {
      if (!isRecord(file) || !Array.isArray(file.assertionResults)) {
        throw new Error(`Shard ${index + 1} contains a malformed testResult entry`)
      }
      const rel = normalizeRepoRelativeTestPath(file.name)
      const dedupKey = rel.toLowerCase()
      if (seenFiles.has(dedupKey)) {
        throw new Error(`Duplicate test file across shards: ${rel}`)
      }
      seenFiles.add(dedupKey)
      mergedResults.push({
        rel,
        entry: { ...file, name: join(resolvedWorkspace, ...rel.split('/')) }
      })
    }
  }

  mergedResults.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  const testResults = mergedResults.map((item) => item.entry)
  const suiteSum = totals.numPassedTestSuites + totals.numFailedTestSuites + totals.numPendingTestSuites
  if (suiteSum !== totals.numTotalTestSuites) {
    throw new Error(`Merged suite counts do not reconcile (${suiteSum} !== ${totals.numTotalTestSuites})`)
  }
  const assertionCount = testResults.reduce((acc, file) => acc + file.assertionResults.length, 0)
  if (assertionCount !== totals.numTotalTests) {
    throw new Error(`Merged test counts do not reconcile (${assertionCount} !== ${totals.numTotalTests})`)
  }

  return {
    numTotalTestSuites: totals.numTotalTestSuites,
    numPassedTestSuites: totals.numPassedTestSuites,
    numFailedTestSuites: totals.numFailedTestSuites,
    numPendingTestSuites: totals.numPendingTestSuites,
    numTotalTests: totals.numTotalTests,
    numPassedTests: totals.numPassedTests,
    numFailedTests: totals.numFailedTests,
    numPendingTests: totals.numPendingTests,
    numTodoTests: totals.numTodoTests,
    startTime: Number.isFinite(startTime) ? startTime : Date.now(),
    success: allSucceeded,
    ...(snapshot ? { snapshot } : {}),
    testResults
  }
}

/**
 * Selects the latest artifact report (highest attempt <= maxAttempt) for each shard 1..expectedShards
 * from a directory populated by `actions/download-artifact` with `merge-multiple: false`.
 */
export function selectLatestShardFiles(shardDir, { runId, maxAttempt, matrixOs, expectedShards }) {
  if (typeof shardDir !== 'string' || !shardDir.trim()) {
    throw new Error('shardDir path is required')
  }
  if (typeof runId !== 'string' || !/^\d+$/.test(runId)) {
    throw new Error(`Invalid runId: ${JSON.stringify(runId)}`)
  }
  if (!Number.isSafeInteger(maxAttempt) || maxAttempt < 1) {
    throw new Error(`maxAttempt must be a positive integer, got ${maxAttempt}`)
  }
  if (typeof matrixOs !== 'string' || !/^[A-Za-z0-9._-]+$/.test(matrixOs)) {
    throw new Error(`Invalid matrixOs: ${JSON.stringify(matrixOs)}`)
  }
  if (!Number.isSafeInteger(expectedShards) || expectedShards < 1) {
    throw new Error(`expectedShards must be a positive integer, got ${expectedShards}`)
  }

  let entries = []
  try {
    entries = readdirSync(shardDir, { withFileTypes: true })
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      entries = []
    } else {
      throw err
    }
  }

  const escapedOs = matrixOs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const dirRe = new RegExp(`^metis-ci-shard-report-${runId}-(\\d+)-${escapedOs}-(\\d+)$`)
  /** @type {Map<number, { attempt: number, dirName: string }>} */
  const bestByShard = new Map()

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const match = dirRe.exec(entry.name)
    if (!match) continue
    const attempt = Number.parseInt(match[1], 10)
    const shard = Number.parseInt(match[2], 10)
    if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > maxAttempt) continue
    if (!Number.isSafeInteger(shard) || shard < 1 || shard > expectedShards) {
      throw new Error(`Unexpected shard index ${shard} for ${matrixOs} (expected 1..${expectedShards})`)
    }
    const prev = bestByShard.get(shard)
    if (!prev || attempt > prev.attempt) {
      bestByShard.set(shard, { attempt, dirName: entry.name })
    }
  }

  const missing = []
  const selected = []
  for (let shard = 1; shard <= expectedShards; shard += 1) {
    const best = bestByShard.get(shard)
    if (!best) {
      missing.push(shard)
      continue
    }
    const filePath = join(shardDir, best.dirName, `metis-ci-shard-${matrixOs}-${shard}.json`)
    let stat
    try {
      stat = lstatSync(filePath)
    } catch {
      throw new Error(`Missing shard report file in ${best.dirName}: metis-ci-shard-${matrixOs}-${shard}.json`)
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Shard report path is not a regular file: ${filePath}`)
    }
    selected.push({ shard, attempt: best.attempt, filePath })
  }

  if (missing.length > 0) {
    throw new Error(
      `Expected ${expectedShards} shard report(s) for ${matrixOs} (run ${runId}, attempt <= ${maxAttempt}), ` +
        `missing shard(s): ${missing.join(', ')}`
    )
  }

  return selected
}

function parseCliArgs(argv) {
  let expectedShards = null
  let workspace = process.cwd()
  let outPath = null
  let shardDir = null
  let runId = null
  let maxAttempt = null
  let matrixOs = null
  const inputs = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--expected') {
      expectedShards = Number.parseInt(argv[++i] ?? '', 10)
    } else if (arg === '--workspace') {
      workspace = argv[++i] ?? ''
    } else if (arg === '--out') {
      outPath = argv[++i] ?? ''
    } else if (arg === '--shard-dir') {
      shardDir = argv[++i] ?? ''
    } else if (arg === '--run-id') {
      runId = argv[++i] ?? ''
    } else if (arg === '--max-attempt') {
      maxAttempt = Number.parseInt(argv[++i] ?? '', 10)
    } else if (arg === '--os') {
      matrixOs = argv[++i] ?? ''
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      inputs.push(arg)
    }
  }
  if (!outPath) throw new Error('--out <path> is required')
  if (!expectedShards) throw new Error('--expected <N> is required')
  if (shardDir !== null) {
    if (inputs.length > 0) throw new Error('Cannot combine --shard-dir with positional shard files')
    if (!runId || !maxAttempt || !matrixOs) {
      throw new Error('--shard-dir requires --run-id, --max-attempt, and --os')
    }
  }
  return { expectedShards, workspace, outPath, shardDir, runId, maxAttempt, matrixOs, inputs }
}

function main() {
  const { expectedShards, workspace, outPath, shardDir, runId, maxAttempt, matrixOs, inputs } = parseCliArgs(
    process.argv.slice(2)
  )
  let files = inputs
  let attemptSummary = ''
  if (shardDir !== null) {
    const selected = selectLatestShardFiles(shardDir, { runId, maxAttempt, matrixOs, expectedShards })
    files = selected.map((item) => item.filePath)
    attemptSummary = ` [attempts: ${selected.map((item) => `s${item.shard}=a${item.attempt}`).join(', ')}]`
  }
  const shards = files.map((file) => JSON.parse(readFileSync(file, 'utf8')))
  const merged = mergeShardReports(shards, { expectedShards, workspace })
  const target = resolve(outPath)
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.tmp-${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(merged)}\n`, 'utf8')
  renameSync(tmp, target)
  console.log(
    `[merge-vitest-reports] merged ${files.length} shards -> ${merged.testResults.length} files, ` +
      `${merged.numTotalTests} tests (success=${merged.success})${attemptSummary}`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main()
  } catch (err) {
    console.error(`[merge-vitest-reports] FAIL — ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
