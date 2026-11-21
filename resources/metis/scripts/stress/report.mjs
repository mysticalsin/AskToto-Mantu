import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
  return dir
}

export function writeText(path, text) {
  writeFileSync(path, text.endsWith('\n') ? text : `${text}\n`)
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
      const info = statSync(path)
      if (info.isDirectory()) visit(path, relative)
      else files.push(relative)
    }
  }
  visit(dir, '')
  const lines = files.map((relative) => `${sha256File(join(dir, relative))}  ${relative}`)
  writeText(join(dir, 'SHA256SUMS'), lines.length ? `${lines.join('\n')}\n` : '')
  return files
}

export function resultMarkdown(scenario) {
  const metrics = scenario.metrics || {}
  const lines = [
    `# ${scenario.id} ${scenario.status.toUpperCase()}`,
    '',
    `Mode: ${scenario.measured ? 'live' : 'dry-run (synthetic, not a Metis measurement)'}`,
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
  const lines = [
    '# Metis desktop stress summary',
    '',
    report.mode === 'dry-run'
      ? 'Mode: dry-run. Each result is a harness self-check on synthetic samples. It is not a measurement of a built Metis app.'
      : 'Mode: live. Figures come from the launched app under test.',
    '',
    `Source commit: ${report.sourceCommit}`,
    `Prerequisite: ${report.prerequisite}`,
    '',
    '| case | head | result | peak RSS | RSS growth | handle delta | leaks | p95 | idle CPU |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const scenario of report.scenarios) {
    const metrics = scenario.metrics || {}
    lines.push(
      `| ${scenario.id} | ${report.head} | ${label(scenario.status)} | ${show(metrics.peakRssBytes)} | ${show(metrics.rssGrowth)} | ${show(metrics.handleDelta)} | ${show(metrics.leaks)} | ${show(metrics.p95Ms)} | ${show(metrics.idleCpuPercent)} |`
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
  return status
}

function show(value) {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 1000) / 1000)
  return String(value)
}

export function writeReport(outDir, report) {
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
      ''
    ].join('\n')
  )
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
  ensureDir(join(dir, 'screenshots'))
  if (extras.screenshots?.length) {
    for (const shot of extras.screenshots) writeFileSync(join(dir, 'screenshots', shot.name), shot.bytes)
  } else {
    writeText(join(dir, 'screenshots', 'not-captured.txt'), extras.screenshotNote)
  }
  writeChecksums(dir)
  return dir
}
