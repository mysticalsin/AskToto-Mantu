#!/usr/bin/env node
/**
 * verification-baseline.mjs — M2-0005. CI verification-baseline report collector.
 *
 * Suite failures are data for the report, not failures of this collector. The workflow uploads the
 * generated Markdown and JSON so every push has a reproducible host-specific verification baseline.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BASELINE, extractSkippedTests, isSkippedStatus, reasonFor, relFileFromVitestName } from '../skip-reasons.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DEFAULT_BASELINE_REF = '2bf21f1c'
const DEFAULT_PATCH_REFS = [
  '40a94207e65e4829641492c40aaf4a83da539f62',
  '6579470314320924d049baedea9858be54afffb5'
]

/**
 * @typedef {{ total: number, passed: number, failed: number, skipped: number, failedIds?: string[] }} SuiteCounts
 * @typedef {{ suite: string, command?: string, status: 'PASS' | 'FAIL' | 'UNAVAILABLE', exitCode: number | null, counts: SuiteCounts | null, note?: string }} BaselineEntry
 */

/**
 * Summarizes a Vitest JSON-reporter object shaped as:
 * `{ testResults: Array<{ name: string, assertionResults: Array<{ title: string, status: string }> }> }`.
 *
 * Counts every assertion result, treats non-running statuses as skipped, and records named failed
 * assertions or file-level collection failures.
 *
 * @param {unknown} report
 * @returns {{ total: number, passed: number, failed: number, skipped: number, failedIds: string[] }}
 */
export function summarizeVitestReport(report) {
  const counts = { total: 0, passed: 0, failed: 0, skipped: 0, failedIds: [] }
  if (!report || typeof report !== 'object') return counts
  const testResults = /** @type {{ testResults?: unknown }} */ (report).testResults
  if (!Array.isArray(testResults)) return counts

  for (const file of testResults) {
    if (!file || typeof file !== 'object') continue
    const relFile = relFileFromVitestName(file.name)
    if (!Array.isArray(file.assertionResults) || file.assertionResults.length === 0) {
      if (file.status === 'failed') {
        counts.total += 1
        counts.failed += 1
        counts.failedIds.push(`${relFile} (failed to collect)`)
      }
      continue
    }
    for (const assertion of file.assertionResults) {
      const status = assertion.status
      counts.total += 1
      if (status === 'passed') {
        counts.passed += 1
      } else if (status === 'failed') {
        counts.failed += 1
        counts.failedIds.push(`${relFile} :: ${assertion.title}`)
      } else if (isSkippedStatus(status)) {
        counts.skipped += 1
      }
    }
  }

  return counts
}

/**
 * Renders a Markdown CI verification-baseline report.
 *
 * PASS and FAIL entries render status, exit code, and Vitest counts. UNAVAILABLE or command-only
 * entries render notes without fabricated counts. Named failed tests are listed after the table.
 *
 * @param {BaselineEntry[]} entries
 * @returns {string}
 */
export function renderBaselineReport(entries) {
  const lines = [
    '# Verification baseline',
    '',
    '| Suite | Command | Status | Exit code | Total | Passed | Failed | Skipped | Note |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |'
  ]

  for (const entry of entries) {
    const counts = entry.counts
    const cells = [
      escapeTableCell(entry.suite),
      escapeTableCell(entry.command ?? ''),
      entry.status,
      entry.exitCode === null ? '' : String(entry.exitCode),
      counts ? String(counts.total) : '',
      counts ? String(counts.passed) : '',
      counts ? String(counts.failed) : '',
      counts ? String(counts.skipped) : '',
      escapeTableCell(entry.note ?? '')
    ]
    lines.push(`| ${cells.join(' | ')} |`)
  }

  const failedIds = entries.flatMap((entry) =>
    (entry.counts?.failedIds ?? []).map((id) => ({ suite: entry.suite, id: redactAbsolutePaths(id) }))
  )
  if (failedIds.length > 0) {
    lines.push('', '## Failing tests', '')
    for (const entry of failedIds) lines.push(`- ${entry.suite}: ${entry.id}`)
  }

  return `${lines.join('\n')}\n`
}

/**
 * Renders the skipped tests inventory collected from the root Vitest report.
 *
 * @param {Array<{ id: string, reason: string }>} inventory
 * @returns {string}
 */
export function renderSkipInventory(inventory) {
  if (inventory.length === 0) return ''
  const lines = ['## Skipped tests', '', '| Test | Reason |', '| --- | --- |']
  for (const entry of inventory) {
    lines.push(`| ${escapeTableCell(entry.id)} | ${escapeTableCell(entry.reason)} |`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Redacts user-specific home directory prefixes from display text while preserving the remaining path.
 *
 * @param {string} text
 * @returns {string}
 */
export function redactAbsolutePaths(text) {
  return String(text)
    .replace(/\/Users\/[^/\s]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '~')
}

function main() {
  let tmp
  let baselineRoot = REPO_ROOT
  let baselineMetadata = null
  /** @type {BaselineEntry[]} */
  const entries = []
  let skipInventory = []

  try {
    const outputDir = resolve(process.argv[2] ?? process.cwd())
    tmp = mkdtempSync(join(tmpdir(), 'metis-verification-baseline-'))
    const prepared = prepareBaselineWorktree(tmp)
    baselineRoot = prepared.root
    baselineMetadata = prepared.metadata

    const install = runCommand('npm', ['ci'], { cwd: baselineRoot })
    if (install.exitCode !== 0) {
      entries.push(
        unavailableEntry('baseline setup', 'npm ci', install.exitCode, 'dependency installation failed in pinned worktree')
      )
      writeReports(outputDir, entries, skipInventory, baselineMetadata)
      process.stdout.write(renderBaselineReport(entries))
      return
    }

    const playwrightArgs = splitArgs(process.env.METIS_PLAYWRIGHT_ARGS)
    if (playwrightArgs.length > 0) {
      const playwright = runCommand('npx', ['playwright', 'install', ...playwrightArgs], { cwd: baselineRoot })
      if (playwright.exitCode !== 0) {
        entries.push(
          unavailableEntry(
            'baseline setup',
            `npx playwright install ${playwrightArgs.join(' ')}`,
            playwright.exitCode,
            'Playwright Chromium installation failed in pinned worktree'
          )
        )
      }
    }

    const rootReportPath = join(tmp, 'root.json')
    const proxyReportPath = join(tmp, 'proxy.json')
    const operatorReportPath = join(tmp, 'operator.json')

    const typecheck = runCommand('npm', ['run', 'typecheck'], { cwd: baselineRoot })
    entries.push(
      commandEntry(
        'npm run typecheck',
        'npm run typecheck',
        typecheck.exitCode,
        'no per-test counts; command does not emit a test report'
      )
    )

    const rootNpmTest = runCommand('npm', ['test'], { cwd: baselineRoot })
    entries.push(
      commandEntry(
        'npm test aggregate',
        'npm test',
        rootNpmTest.exitCode,
        'aggregate root/proxy/operator gate; per-suite counts are recorded by the JSON reporter rows below'
      )
    )

    const bugs = runCommand('npm', ['run', 'check:bugs'], { cwd: baselineRoot })
    entries.push(
      commandEntry(
        'npm run check:bugs',
        'npm run check:bugs',
        bugs.exitCode,
        'no per-test counts; command does not emit a test report'
      )
    )

    const licenseServer = runCommand(process.execPath, [
      '../scripts/hermetic/run-with-sandbox.mjs',
      '--',
      process.execPath,
      '--test'
    ], { cwd: join(baselineRoot, 'license-server') })
    entries.push(
      tapEntry(
        'license-server node --test',
        'node ../scripts/hermetic/run-with-sandbox.mjs -- node --test',
        licenseServer.exitCode,
        licenseServer.output,
        'M2-0190 hermetic wrapper used; node:test TAP output does not emit JSON counts'
      )
    )

    const root = runCommand('npx', ['vitest', 'run', '--reporter=json', `--outputFile=${rootReportPath}`], {
      cwd: baselineRoot
    })
    entries.push(vitestEntry('root npm test suite', 'npx vitest run --reporter=json', root.exitCode, rootReportPath))

    const skips = runCommand('npm', ['run', 'check:skips', '--', rootReportPath], { cwd: baselineRoot })
    const skipSummary = skipEntry(skips.exitCode, rootReportPath)
    entries.push(skipSummary.entry)
    skipInventory = skipSummary.inventory

    const proxy = runCommand('npx', [
      'vitest',
      'run',
      '--config',
      'cloudflare-proxy/vitest.config.ts',
      '--reporter=json',
      `--outputFile=${proxyReportPath}`
    ], { cwd: baselineRoot })
    entries.push(
      vitestEntry(
        'proxy npm test suite',
        'npx vitest run --config cloudflare-proxy/vitest.config.ts --reporter=json',
        proxy.exitCode,
        proxyReportPath
      )
    )

    const operator = runCommand('npx', [
      'vitest',
      'run',
      '--config',
      'operator/vitest.config.ts',
      '--reporter=json',
      `--outputFile=${operatorReportPath}`
    ], { cwd: baselineRoot })
    entries.push(
      vitestEntry(
        'operator npm test suite',
        'npx vitest run --config operator/vitest.config.ts --reporter=json',
        operator.exitCode,
        operatorReportPath
      )
    )

    entries.push(swiftEntry(baselineRoot))

    const markdown = writeReports(outputDir, entries, skipInventory, baselineMetadata)
    process.stdout.write(markdown)
  } finally {
    if (baselineRoot !== REPO_ROOT) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', baselineRoot], { cwd: REPO_ROOT, stdio: 'ignore' })
      } catch {
        /* best-effort cleanup only */
      }
    }
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  }
}

function commandEntry(suite, command, exitCode, note) {
  /** @type {BaselineEntry} */
  const entry = {
    suite,
    command,
    status: exitCode === 0 ? 'PASS' : 'FAIL',
    exitCode,
    counts: null,
    note
  }
  return entry
}

function unavailableEntry(suite, command, exitCode, note) {
  /** @type {BaselineEntry} */
  const entry = {
    suite,
    command,
    status: 'UNAVAILABLE',
    exitCode,
    counts: null,
    note
  }
  return entry
}

function vitestEntry(suite, command, exitCode, reportPath) {
  const report = readJsonReport(reportPath)
  if (!report) {
    /** @type {BaselineEntry} */
    const unavailable = {
      suite,
      command,
      status: 'UNAVAILABLE',
      exitCode,
      counts: null,
      note: 'vitest JSON report was not readable'
    }
    return unavailable
  }
  /** @type {BaselineEntry} */
  const entry = {
    suite,
    command,
    status: exitCode === 0 ? 'PASS' : 'FAIL',
    exitCode,
    counts: summarizeVitestReport(report)
  }
  return entry
}

export function buildSkipSummary(report, platform = process.platform) {
  const skipped = extractSkippedTests(report)
  const undeclared = skipped.filter((skip) => !reasonFor(skip.id))
  const allowed = BASELINE[platform]
  const baselineNote =
    allowed === undefined ? `no declared baseline for ${platform}` : `declared baseline ceiling ${allowed}`
  const inventory = skipped.map((skip) => ({
    id: redactAbsolutePaths(skip.id),
    reason: reasonFor(skip.id) ?? 'UNDECLARED'
  }))

  return { skipped, undeclared, baselineNote, inventory }
}

function skipEntry(exitCode, reportPath) {
  const report = readJsonReport(reportPath)
  if (!report) {
    /** @type {{ entry: BaselineEntry, inventory: Array<{ id: string, reason: string }> }} */
    const unreadable = {
      entry: {
        suite: 'check:skips',
        command: 'npm run check:skips',
        status: exitCode === 0 ? 'PASS' : 'FAIL',
        exitCode,
        counts: null,
        note: 'root vitest JSON report was not readable; skip count was not measured'
      },
      inventory: []
    }
    return unreadable
  }
  const { skipped, undeclared, baselineNote, inventory } = buildSkipSummary(report)

  /** @type {{ entry: BaselineEntry, inventory: Array<{ id: string, reason: string }> }} */
  const summary = {
    entry: {
      suite: 'check:skips',
      command: 'npm run check:skips',
      status: exitCode === 0 ? 'PASS' : 'FAIL',
      exitCode,
      counts: null,
      note:
        `${skipped.length} skipped tests found in the root vitest report; ${baselineNote}; ` +
        `${undeclared.length} undeclared`
    },
    inventory
  }
  return summary
}

function swiftEntry(baselineRoot) {
  if (process.platform !== 'darwin') {
    /** @type {BaselineEntry} */
    const unavailable = {
      suite: 'native-app/MetisKit swift test',
      command: 'bash scripts/hermetic/run-swift-tests.sh native-app/MetisKit',
      status: 'UNAVAILABLE',
      exitCode: null,
      counts: null,
      note: 'M2-0190 swift wrapper is macOS-only; this runner is not darwin'
    }
    return unavailable
  }
  const swift = runCommand('bash', ['scripts/hermetic/run-swift-tests.sh', 'native-app/MetisKit'], { cwd: baselineRoot })
  return swiftOutputEntry(
    'native-app/MetisKit swift test',
    'bash scripts/hermetic/run-swift-tests.sh native-app/MetisKit',
    swift.exitCode,
    swift.output,
    'M2-0190 hermetic swift wrapper used; swift test output does not emit JSON counts'
  )
}

function readJsonReport(reportPath) {
  if (!existsSync(reportPath)) return null
  try {
    return JSON.parse(readFileSync(reportPath, 'utf8'))
  } catch {
    return null
  }
}

function runCommand(file, args, options = {}) {
  try {
    const output = execFileSync(file, args, {
      cwd: options.cwd ?? REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 100 * 1024 * 1024,
      shell: process.platform === 'win32'
    })
    return { exitCode: 0, output }
  } catch (error) {
    const stdout = Buffer.isBuffer(error.stdout) ? error.stdout.toString('utf8') : String(error.stdout ?? '')
    const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : String(error.stderr ?? '')
    return { exitCode: typeof error.status === 'number' ? error.status : 1, output: `${stdout}${stderr}` }
  }
}

function escapeTableCell(value) {
  return String(value).replaceAll('|', '\\|').replace(/\r?\n/g, '<br>')
}

function prepareBaselineWorktree(tmp) {
  const baselineRef = process.env.METIS_BASELINE_REF || DEFAULT_BASELINE_REF
  const patchRefs = splitArgs(process.env.METIS_BASELINE_PATCH_REFS).length
    ? splitArgs(process.env.METIS_BASELINE_PATCH_REFS)
    : DEFAULT_PATCH_REFS
  const root = join(tmp, 'baseline-worktree')

  execFileSync('git', ['worktree', 'add', '--detach', root, baselineRef], { cwd: REPO_ROOT, stdio: 'inherit' })
  for (const ref of patchRefs) {
    execFileSync('git', ['cherry-pick', '--no-commit', ref], { cwd: root, stdio: 'inherit' })
  }

  return {
    root,
    metadata: {
      collectorCommit: process.env.GITHUB_SHA ?? null,
      baselineRef,
      patchRefs,
      baselineHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      baselineStatus: execFileSync('git', ['status', '--short'], { cwd: root, encoding: 'utf8' }).trim(),
      platform: process.platform,
      nodeVersion: process.version
    }
  }
}

function writeReports(outputDir, entries, skipInventory, metadata) {
  mkdirSync(outputDir, { recursive: true })
  const markdown = `${renderBaselineReport(entries)}${renderSkipInventory(skipInventory)}`
  writeFileSync(join(outputDir, 'verification-baseline.md'), markdown)
  writeFileSync(
    join(outputDir, 'verification-baseline.json'),
    `${JSON.stringify(
      {
        metadata,
        suites: entries,
        skipInventory
      },
      null,
      2
    )}\n`
  )
  return markdown
}

function tapEntry(suite, command, exitCode, output, note) {
  const counts = summarizeTap(output)
  return {
    suite,
    command,
    status: exitCode === 0 ? 'PASS' : 'FAIL',
    exitCode,
    counts,
    note
  }
}

function swiftOutputEntry(suite, command, exitCode, output, note) {
  const counts = summarizeSwiftOutput(output)
  return {
    suite,
    command,
    status: exitCode === 0 ? 'PASS' : 'FAIL',
    exitCode,
    counts,
    note
  }
}

function summarizeTap(output) {
  const text = String(output ?? '')
  const total = Number(text.match(/^# tests\s+(\d+)/m)?.[1] ?? 0)
  const passed = Number(text.match(/^# pass\s+(\d+)/m)?.[1] ?? 0)
  const failed = Number(text.match(/^# fail\s+(\d+)/m)?.[1] ?? 0)
  const skipped = Number(text.match(/^# skipped\s+(\d+)/m)?.[1] ?? 0)
  const failedIds = [...text.matchAll(/^not ok \d+\s+-\s+(.+)$/gm)].map((match) => redactAbsolutePaths(match[1]))
  return { total, passed, failed, skipped, failedIds }
}

function summarizeSwiftOutput(output) {
  const text = String(output ?? '')
  const match = text.match(/Executed\s+(\d+)\s+tests?,\s+with\s+(\d+)\s+failures?/)
  if (!match) return null
  const total = Number(match[1])
  const failed = Number(match[2])
  return { total, passed: total - failed, failed, skipped: 0, failedIds: [] }
}

function splitArgs(value) {
  return String(value ?? '')
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
