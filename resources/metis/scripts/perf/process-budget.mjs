/** CPU and RSS budgets for every Métis process, summed. Pure: the sampler injects the process list. */

const MB = 1024 * 1024
const FIVE_MIN_MS = 5 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

export const SAMPLE_INTERVAL_MS = 1000
export const QA_BUNDLE_ID = 'com.mantu.asktoto.qa'

export const BUDGET = {
  idleCpuAvgMax: 1,
  idleRssAvgMaxBytes: 350 * MB,
  listeningCpuAvgMaxApple: 15,
  listeningCpuAvgMaxWindows: 25,
  listeningRssAvgMaxBytes: 900 * MB,
  leakBytesPerHourMax: 50 * MB,
  dictationFirstTextMaxMs: 700,
  dictationCpuIdleWithinMs: 5_000,
  launchColdMaxMs: 2_000,
  launchFrameP95MaxMs: 20
}

const WINDOWS_LISTENING_CHECK = [
  'node scripts/perf/sample-metis.mjs --scenario listening --seconds 3600 --host win32',
  'node scripts/perf/check-budget.mjs listening.json'
].join(' && ')

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * sorted.length) - 1
  const index = Math.min(sorted.length - 1, Math.max(0, rank))
  return sorted[index]
}

function commandOf(row) {
  return typeof row?.command === 'string' ? row.command : ''
}

function isProductionIdentity(command) {
  return command.includes('com.mantu.asktoto') && !command.includes('com.mantu.asktoto.qa')
}

function isQaCommand(command) {
  return command.includes(QA_BUNDLE_ID) || command.includes('Metis QA') || command.includes('asktoto-qa')
}

function isSampleRow(row) {
  return row.pid > 0 && Number.isFinite(row.cpuPercent) && row.rssBytes >= 0
}

function roleFor(row, included) {
  if (!included.has(row.ppid)) return 'main'
  if (row.command.includes('--type=renderer')) return 'renderer'
  if (row.command.includes('--type=utility')) return 'utility'
  if (row.command.includes('--type=worker')) return 'worker'
  return 'helper'
}

/**
 * @typedef {Object} ProcessRow
 * @property {number} pid
 * @property {number} ppid
 * @property {number} cpuPercent
 * @property {number} rssBytes
 * @property {string} command
 * @typedef {ProcessRow & { role: string }} SelectedProcess
 * @typedef {{ ok: true, processes: SelectedProcess[] } | { ok: false, reason: 'production-identity' }} SelectResult
 */

/**
 * @param {ProcessRow[]} rows
 * @returns {SelectResult}
 */
export function selectMetisTree(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (list.some((row) => isProductionIdentity(commandOf(row)))) {
    return { ok: false, reason: 'production-identity' }
  }
  const valid = list.filter(isSampleRow)
  const included = new Set(valid.filter((row) => isQaCommand(row.command)).map((row) => row.pid))
  let grew = true
  while (grew) {
    grew = false
    for (const row of valid) {
      if (included.has(row.pid) || !included.has(row.ppid)) continue
      included.add(row.pid)
      grew = true
    }
  }
  const processes = []
  for (const row of valid) {
    if (!included.has(row.pid)) continue
    processes.push({
      pid: row.pid,
      ppid: row.ppid,
      cpuPercent: row.cpuPercent,
      rssBytes: row.rssBytes,
      command: row.command,
      role: roleFor(row, included)
    })
  }
  return { ok: true, processes }
}

function sumOf(sample, field) {
  const processes = Array.isArray(sample?.processes) ? sample.processes : []
  return processes.reduce((total, proc) => total + (Number(proc[field]) || 0), 0)
}

export function summarizeSeries(samples) {
  const empty = {
    cpu: { avg: null, p95: null },
    rssBytes: { avg: null, first: null, last: null, growth: null, growthPerHour: null },
    processes: []
  }
  if (!Array.isArray(samples) || samples.length === 0) return empty
  const points = samples.map((sample) => ({
    atMs: sample.atMs,
    cpu: sumOf(sample, 'cpuPercent'),
    rss: sumOf(sample, 'rssBytes')
  }))
  const cpus = points.map((point) => point.cpu)
  const first = points[0]
  const last = points[points.length - 1]
  const span = points.length >= 2 ? last.atMs - first.atMs : 0
  const growth = points.length >= 2 ? last.rss - first.rss : null
  const byPid = new Map()
  for (const sample of samples) {
    for (const proc of sample.processes ?? []) {
      const row = byPid.get(proc.pid) ?? { pid: proc.pid, role: proc.role, command: proc.command, cpu: 0, rss: 0, n: 0 }
      row.cpu += proc.cpuPercent
      row.rss += proc.rssBytes
      row.n += 1
      row.role = proc.role
      row.command = proc.command
      byPid.set(proc.pid, row)
    }
  }
  return {
    cpu: { avg: cpus.reduce((total, value) => total + value, 0) / cpus.length, p95: percentile(cpus, 95) },
    rssBytes: {
      avg: points.reduce((total, point) => total + point.rss, 0) / points.length,
      first: first.rss,
      last: last.rss,
      growth,
      growthPerHour: growth === null || span <= 0 ? null : (growth * HOUR_MS) / span
    },
    processes: [...byPid.values()].map((row) => ({
      pid: row.pid,
      role: row.role,
      command: row.command,
      cpuAvg: row.cpu / row.n,
      rssAvg: row.rss / row.n
    }))
  }
}

export function topCosts(summary, limit = 10) {
  const rows = summary?.processes ?? []
  const cpu = [...rows].sort((a, b) => b.cpuAvg - a.cpuAvg).slice(0, limit)
  const rss = [...rows].sort((a, b) => b.rssAvg - a.rssAvg).slice(0, limit)
  return { cpu, rss }
}

function line(id, status, detail, check) {
  return { id, status, detail, check }
}

function overall(lines) {
  if (lines.some((item) => item.status === 'fail')) return 'fail'
  if (lines.some((item) => item.status === 'unknown')) return 'unknown'
  return 'pass'
}

function spanMs(samples) {
  if (samples.length < 2) return 0
  return samples[samples.length - 1].atMs - samples[0].atMs
}

/**
 * How long the series actually covers. N ticks at 1s end one interval after the first,
 * and a clock that is slightly early still counts when the gaps stay near one second.
 * Samples that share one timestamp do not.
 */
function observedWindowMs(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return 0
  const spanned = spanMs(samples) + SAMPLE_INTERVAL_MS
  const counted = samples.length * SAMPLE_INTERVAL_MS
  if (samples.length >= 2 && spanned >= counted * 0.95) return Math.max(spanned, counted)
  return spanned
}

function sawProcess(samples) {
  return samples.some((sample) => Array.isArray(sample.processes) && sample.processes.length > 0)
}

function idleLines(samples) {
  const check = 'node scripts/perf/sample-metis.mjs --scenario idle --seconds 300'
  if (!sawProcess(samples) || observedWindowMs(samples) < FIVE_MIN_MS) {
    return [
      line('idle-cpu', 'unknown', 'need a 5 min sample of the QA build', check),
      line('idle-rss', 'unknown', 'need a 5 min sample of the QA build', check)
    ]
  }
  const summary = summarizeSeries(samples)
  return [
    line('idle-cpu', summary.cpu.avg < BUDGET.idleCpuAvgMax ? 'pass' : 'fail', `avg ${summary.cpu.avg}`, check),
    line(
      'idle-rss',
      summary.rssBytes.avg < BUDGET.idleRssAvgMaxBytes ? 'pass' : 'fail',
      `avg ${summary.rssBytes.avg}`,
      check
    )
  ]
}

function listeningLines(report, samples) {
  const host = report.host === 'win32' ? 'win32' : 'darwin'
  const check = `node scripts/perf/sample-metis.mjs --scenario listening --seconds 3600 --host ${host}`
  const cap = host === 'win32' ? BUDGET.listeningCpuAvgMaxWindows : BUDGET.listeningCpuAvgMaxApple
  const lines = []
  const saw = sawProcess(samples)
  const summary = saw ? summarizeSeries(samples) : null
  const windowMs = observedWindowMs(samples)
  if (!saw || windowMs < FIVE_MIN_MS || !summary) {
    lines.push(line('listening-cpu', 'unknown', 'need a 5 min sample of the QA build', check))
    lines.push(line('listening-rss', 'unknown', 'need a 5 min sample of the QA build', check))
  } else {
    lines.push(line('listening-cpu', summary.cpu.avg < cap ? 'pass' : 'fail', `avg ${summary.cpu.avg}`, check))
    lines.push(
      line(
        'listening-rss',
        summary.rssBytes.avg < BUDGET.listeningRssAvgMaxBytes ? 'pass' : 'fail',
        `avg ${summary.rssBytes.avg}`,
        check
      )
    )
  }
  const growth = summary ? summary.rssBytes.growthPerHour : null
  const leakReady = saw && windowMs >= HOUR_MS && growth !== null
  lines.push(
    line(
      'listening-leak',
      !leakReady ? 'unknown' : growth > BUDGET.leakBytesPerHourMax ? 'fail' : 'pass',
      leakReady ? `growth ${growth}` : 'need a 60 min sample',
      check
    )
  )
  if (host !== 'win32') {
    lines.push(line('listening-windows', 'unknown', 'measure on a Windows host', WINDOWS_LISTENING_CHECK))
  }
  return lines
}

function dictationLines(report) {
  const check = 'node scripts/perf/sample-metis.mjs --scenario dictation'
  const timing = report.dictation
  if (!timing || !Number.isFinite(timing.firstTextMs) || !Number.isFinite(timing.cpuIdleWithinMs)) {
    return [
      line('dictation-first-text', 'unknown', 'first text was not measured', check),
      line('dictation-cpu-idle', 'unknown', 'return to idle was not measured', check)
    ]
  }
  return [
    line(
      'dictation-first-text',
      timing.firstTextMs < BUDGET.dictationFirstTextMaxMs ? 'pass' : 'fail',
      `${timing.firstTextMs} ms`,
      check
    ),
    line(
      'dictation-cpu-idle',
      timing.cpuIdleWithinMs <= BUDGET.dictationCpuIdleWithinMs ? 'pass' : 'fail',
      `${timing.cpuIdleWithinMs} ms`,
      check
    )
  ]
}

function launchLines(report) {
  const check = 'node scripts/perf/sample-metis.mjs --scenario launch'
  const timing = report.launch
  if (!timing || !Number.isFinite(timing.coldStartMs) || !Number.isFinite(timing.frameP95Ms)) {
    return [
      line('launch-cold', 'unknown', 'cold start was not measured', check),
      line('launch-frame', 'unknown', 'frame time was not measured', check)
    ]
  }
  return [
    line(
      'launch-cold',
      timing.coldStartMs < BUDGET.launchColdMaxMs ? 'pass' : 'fail',
      `${timing.coldStartMs} ms`,
      check
    ),
    line(
      'launch-frame',
      timing.frameP95Ms < BUDGET.launchFrameP95MaxMs ? 'pass' : 'fail',
      `${timing.frameP95Ms} ms`,
      check
    )
  ]
}

export function checkBudget(report) {
  const samples = Array.isArray(report?.samples) ? report.samples : []
  const scenario = report?.scenario
  let lines
  if (scenario === 'idle') lines = idleLines(samples)
  else if (scenario === 'listening') lines = listeningLines(report ?? {}, samples)
  else if (scenario === 'dictation') lines = dictationLines(report ?? {})
  else if (scenario === 'launch') lines = launchLines(report ?? {})
  else lines = [line('scenario', 'unknown', 'unknown scenario', 'pass --scenario')]
  return { status: overall(lines), lines }
}

export async function collectSamples({ seconds, listProcesses, sleep, now }) {
  if (!Number.isInteger(seconds) || seconds < 1) throw new Error('seconds must be a positive integer')
  const samples = []
  for (let index = 0; index < seconds; index += 1) {
    if (index > 0) await sleep(SAMPLE_INTERVAL_MS)
    const selected = selectMetisTree(await listProcesses())
    if (!selected.ok) return selected
    samples.push({ atMs: now(), processes: selected.processes })
  }
  return { ok: true, samples }
}
