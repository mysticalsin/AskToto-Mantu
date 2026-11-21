import { createHash } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assertNoSymlinkAncestors, scrubLogText, stressError } from './guards.mjs'

export function ensureDir(dir) {
  assertNoSymlinkAncestors(dir)
  mkdirSync(dir, { recursive: true })
  assertNoSymlinkAncestors(dir)
  if (lstatSync(dir).isSymbolicLink()) throw stressError('STRESS_PATH', `refuse to use symlink directory ${dir}`)
  return dir
}

export function writePrivateFile(path, data) {
  assertNoSymlinkAncestors(dirname(path))
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
  let fd
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile()) throw stressError('STRESS_PATH', `refuse to write through ${path}`)
    fd = openSync(path, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW)
  }
  try {
    writeSync(fd, payload)
  } finally {
    closeSync(fd)
  }
}

export function writeText(path, text) {
  const body = text.endsWith('\n') ? text : `${text}\n`
  writePrivateFile(path, scrubLogText(body))
}

export function csv(rows, headers) {
  const lines = [headers.join(',')]
  for (const row of rows) {
    lines.push(headers.map((header) => formatCell(row[header])).join(','))
  }
  return `${lines.join('\n')}\n`
}

function formatCell(value) {
  if (value === null || value === undefined) return ''
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function sha256File(path) {
  return sha256Buffer(readFileSync(path))
}

export function writeChecksums(dir) {
  const files = []
  const visit = (current, prefix) => {
    for (const name of readdirSync(current).sort()) {
      if (name === 'SHA256SUMS') continue
      const path = join(current, name)
      const relative = prefix ? `${prefix}/${name}` : name
      const info = lstatSync(path)
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) visit(path, relative)
      else files.push(relative)
    }
  }
  visit(dir, '')
  const lines = files.map((relative) => `${sha256File(join(dir, relative))}  ${relative}`)
  writeText(join(dir, 'SHA256SUMS'), lines.length ? `${lines.join('\n')}\n` : '')
  return files
}

/**
 * Published status for one case.
 * measured:false never returns pass. Dry-run is DRY_RUN. Any other unmeasured
 * or incomplete short soak is NOT_MEASURED. A live block stays blocked.
 */
export function publishStatus({
  measured,
  dryRun = false,
  shortSoak = false,
  evaluatorStatus,
  blocked = false,
  infra = false,
  network = false,
  hardFail = false,
  substitute = false,
  partial = false
}) {
  if (infra || network) return 'infra-error'
  if (blocked) return 'blocked'
  if (substitute) return evaluatorStatus === 'fail' ? 'SUBSTITUTE-FAIL' : 'SUBSTITUTE-PASS'
  if (dryRun || measured !== true) return 'not_measured'
  if (hardFail || evaluatorStatus === 'fail') return 'fail'
  if (shortSoak || partial) return 'M1-partial'
  if (evaluatorStatus === 'pass') return 'pass'
  return 'not_measured'
}

export function isMeasuredPass(scenario) {
  return scenario?.measured === true && scenario?.status === 'pass' && scenario?.m1Complete !== false
}

export function countMeasuredPasses(scenarios) {
  return (scenarios || []).filter((scenario) => isMeasuredPass(scenario)).length
}

export function displayedStatus(scenario) {
  if (scenario?.measured !== true && (scenario?.status === 'pass' || scenario?.status === 'PASS')) return 'not_measured'
  return scenario?.status
}

export function assertNoUnmeasuredPass(scenarios) {
  for (const scenario of scenarios || []) {
    if (scenario?.measured !== true && (scenario?.status === 'pass' || scenario?.status === 'PASS')) {
      throw new Error(`refuse to report pass for unmeasured case ${scenario.id || ''}`)
    }
  }
}

export function resultMarkdown(scenario) {
  const metrics = scenario.metrics || {}
  const status = displayedStatus(scenario)
  const lines = [
    `# ${scenario.id} ${label(status)}`,
    '',
    `Mode: ${scenario.measured ? 'live' : 'dry-run (synthetic, not a Metis measurement)'}`,
    `M1-complete: ${scenario.m1Complete === true ? 'yes' : 'no'}`,
    `Attempts: ${scenario.timings?.attempts ?? 1}`,
    `Elapsed ms: ${scenario.timings?.elapsedMs ?? ''}`,
    `Cap ms: ${scenario.timings?.capMs ?? ''}`,
    `Peak RSS bytes: ${metrics.peakRssBytes ?? ''}`,
    `RSS growth: ${metrics.rssGrowth ?? ''}`,
    `Handle delta: ${metrics.handleDelta ?? ''}`,
    `Leaks: ${metrics.leaks ?? ''}`,
    `p95 ms: ${metrics.p95Ms ?? ''}`,
    `Idle CPU percent: ${metrics.idleCpuPercent ?? ''}`,
    ''
  ]
  if (scenario.reasons?.length) {
    lines.push('Reasons:')
    for (const reason of scenario.reasons) lines.push(`- ${reason}`)
    lines.push('')
  }
  if (scenario.repro) {
    lines.push(
      `Repro: case ${scenario.repro.case}, seed ${scenario.repro.seed}, round ${scenario.repro.round}, timestamp ${scenario.repro.timestamp}`
    )
    lines.push('')
  }
  return lines.join('\n')
}

export function summaryMarkdown(report) {
  const scenarios = report.scenarios || []
  const measuredPasses = countMeasuredPasses(scenarios.map((scenario) => ({ ...scenario, status: displayedStatus(scenario) })))
  const lines = [
    '# Metis desktop stress summary',
    '',
    report.mode === 'dry-run'
      ? 'Mode: dry-run. Rows are not_measured. DRY-RUN: NOT MEASURED. They are not passes.'
      : 'Mode: live. Only a measured pass is counted below. M8 is derived from M1 when both are present.',
    '',
    report.shortSoak
      ? `Soak: short-soak ${report.shortSoak.ms} ms. M1-complete: no. This is not the 2 h 15 min case.`
      : 'Soak: full case caps. M1-complete only when a live M1 pass is measured.',
    '',
    `Measured passes: ${measuredPasses}`,
    `Source commit: ${report.sourceCommit}`,
    `Prerequisite: ${report.prerequisite}`,
    '',
    '| case | head | result | peak RSS | RSS growth | handle delta | leaks | p95 | idle CPU |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const scenario of scenarios) {
    const metrics = scenario.metrics || {}
    lines.push(
      `| ${scenario.id} | ${report.head} | ${label(displayedStatus(scenario))} | ${show(metrics.peakRssBytes)} | ${show(metrics.rssGrowth)} | ${show(metrics.handleDelta)} | ${show(metrics.leaks)} | ${show(metrics.p95Ms)} | ${show(metrics.idleCpuPercent)} |`
    )
  }
  lines.push('')
  const failures = report.scenarios.filter((scenario) => scenario.status === 'fail' && scenario.repro)
  if (failures.length) {
    lines.push('## Repros')
    lines.push('')
    for (const scenario of failures) {
      const repro = scenario.repro
      lines.push(`- ${scenario.id}: case ${repro.case}, seed ${repro.seed}, round ${repro.round}, timestamp ${repro.timestamp}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function label(status) {
  if (status === 'pass') return 'PASS'
  if (status === 'fail') return 'FAIL'
  if (status === 'blocked') return 'BLOCKED'
  if (status === 'infra-error') return 'INFRA-ERROR'
  if (status === 'DRY_RUN' || status === 'NOT_MEASURED') return status
  return status
}

function show(value) {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 1000) / 1000)
  return String(value)
}

export function writeReport(outDir, report) {
  assertNoUnmeasuredPass(report.scenarios)
  ensureDir(outDir)
  writeText(join(outDir, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
  writeText(join(outDir, 'SUMMARY.md'), summaryMarkdown(report))
  writeText(
    join(outDir, 'HEAD.txt'),
    [
      `sourceCommit: ${report.sourceCommit}`,
      `head: ${report.head}`,
      `prerequisite: ${report.prerequisite}`,
      `packSha256: ${report.packSha256}`,
      `appVersion: ${report.app.version ?? ''}`,
      `appPath: ${report.app.path ?? ''}`,
      `appKind: ${report.app.kind ?? ''}`,
      `executableSha256: ${report.app.executableSha256 ?? ''}`,
      `mode: ${report.mode}`,
      `harnessCommit: ${report.harnessCommit ?? ''}`,
      `bundleSha256: ${report.app?.bundleSha256 ?? ''}`,
      `shortSoak: ${report.shortSoak ? report.shortSoak.label : 'no'}`,
      `m1Complete: ${report.shortSoak ? 'no' : 'only a measured live M1 pass'}`,
      ''
    ].join('\n')
  )
  writeChecksums(outDir)
}

export function writeCaseDir(outDir, scenario, extras) {
  const dir = ensureDir(join(outDir, scenario.id))
  writeText(join(dir, 'metrics.csv'), csv(extras.metrics, extras.metricHeaders))
  writeText(join(dir, 'handles.csv'), csv(extras.handles, ['tMs', 'handles']))
  writeText(join(dir, 'footprint'), extras.footprint)
  writeText(join(dir, 'leaks'), extras.leaks)
  writeText(join(dir, 'app-log-excerpt.txt'), extras.logExcerpt)
  writeText(join(dir, 'RESULT.md'), resultMarkdown(scenario))
  if (extras.energy) writeText(join(dir, 'energy.csv'), extras.energy)
  if (extras.heap) writeText(join(dir, 'heap.json'), `${JSON.stringify(extras.heap, null, 2)}\n`)
  ensureDir(join(dir, 'screenshots'))
  if (extras.screenshots?.length) {
    for (const shot of extras.screenshots) writePrivateFile(join(dir, 'screenshots', shot.name), shot.bytes)
  } else {
    writeText(join(dir, 'screenshots', 'not-captured.txt'), extras.screenshotNote)
  }
  writeChecksums(dir)
  return dir
}
