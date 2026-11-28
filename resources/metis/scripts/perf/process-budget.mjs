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
  'node scripts/perf/sample-metis.mjs --scenario listening --seconds 3600 --host win32 --exe <qa-exe>',
  'node scripts/perf/check-budget.mjs listening.json'
].join(' && ')

const WINDOWS_IDLE_CHECK =
  'node scripts/perf/sample-metis.mjs --scenario idle --seconds 300 --host win32 --exe <qa-exe>'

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

function qaExecutableOf(options) {
  if (!options || typeof options !== 'object') return ''
  const value = options.qaExecutable
  return typeof value === 'string' ? value.trim() : ''
}

/** First executable on a Win32 command line. Quoted paths keep their spaces. Darwin rows have no `.exe`. */
function windowsExeOf(command) {
  const text = String(command ?? '').trim()
  if (text.startsWith('"')) {
    const end = text.indexOf('"', 1)
    if (end > 1) return text.slice(1, end)
  }
  const at = text.toLowerCase().indexOf('.exe')
  if (at >= 0) return text.slice(0, at + 4)
  return ''
}

function normalizeWinExe(path) {
  let text = String(path ?? '').trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).trim()
  text = text.replace(/\//g, '\\')
  const lower = text.toLowerCase()
  if (lower.startsWith('\\\\?\\unc\\')) text = `\\\\${text.slice(8)}`
  else if (lower.startsWith('\\\\?\\')) text = text.slice(4)
  return text.toLowerCase()
}

function sameWinExe(command, qaExecutable) {
  const exe = normalizeWinExe(windowsExeOf(command))
  const wanted = normalizeWinExe(windowsExeOf(qaExecutable) || qaExecutable)
  if (!exe.endsWith('.exe') || !wanted.endsWith('.exe')) return false
  return exe === wanted
}

function hasQaMarker(command) {
  return command.includes(QA_BUNDLE_ID) || command.includes('Metis QA') || command.includes('asktoto-qa')
}

/** Shipping install layouts. A QA copy launched from somewhere else is not one of these. */
function isShippingMetisExe(command) {
  const exe = normalizeWinExe(windowsExeOf(command))
  if (!exe.endsWith('\\metis.exe')) return false
  return (
    /\\program files\\metis\\metis\.exe$/.test(exe) ||
    /\\program files\\métis\\metis\.exe$/.test(exe) ||
    /\\program files \(x86\)\\metis\\metis\.exe$/.test(exe) ||
    /\\program files \(x86\)\\métis\\metis\.exe$/.test(exe) ||
    /\\appdata\\local\\programs\\metis\\metis\.exe$/.test(exe) ||
    /\\appdata\\local\\programs\\métis\\metis\.exe$/.test(exe)
  )
}

function isShippingBundle(command) {
  return command.includes('com.mantu.asktoto') && !command.includes(QA_BUNDLE_ID)
}

function isBareShippingExe(command) {
  return isShippingMetisExe(command) && !hasQaMarker(command)
}

/** A shipping child counts only when it is the same exe as a QA ancestor (its renderer), not a second install. */
function ancestorHasSameExe(row, byPid, included) {
  const exe = normalizeWinExe(windowsExeOf(commandOf(row)))
  if (!exe.endsWith('.exe')) return false
  let parentId = row.ppid
  const seen = new Set()
  while (included.has(parentId) && !seen.has(parentId)) {
    seen.add(parentId)
    const parent = byPid.get(parentId)
    if (!parent) return false
    if (normalizeWinExe(windowsExeOf(commandOf(parent))) === exe) return true
    parentId = parent.ppid
  }
  return false
}

/**
 * Darwin QA puts the bundle id, "Metis QA", or asktoto-qa on argv. Windows QA is Metis.exe, and
 * those strings are not on CommandLine. Match the exe the harness launched, or one of those markers.
 * A Program Files or per-user install without a marker is shipping, even when `--exe` names it.
 * ASKTOTO_USERDATA is an environment variable and is not on CommandLine.
 */
function isQaCommand(command, qaExecutable) {
  if (hasQaMarker(command)) return true
  if (isShippingMetisExe(command)) return false
  return sameWinExe(command, qaExecutable)
}

function isSampleRow(row) {
  return row.pid > 0 && Number.isFinite(row.cpuPercent) && row.rssBytes >= 0
}

function roleFor(row, included) {
  const command = commandOf(row)
  if (!included.has(row.ppid)) return 'main'
  if (command.includes('--type=renderer')) return 'renderer'
  if (command.includes('--type=utility')) return 'utility'
  if (command.includes('--type=worker')) return 'worker'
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
 * @param {{ qaExecutable?: string } | null} [options] Exe the harness launched. Not an environment variable.
 * @returns {SelectResult}
 */
export function selectMetisTree(rows, options) {
  const qaExecutable = qaExecutableOf(options)
  const list = Array.isArray(rows) ? rows : []
  if (list.some((row) => isShippingBundle(commandOf(row)))) {
    return { ok: false, reason: 'production-identity' }
  }
  const valid = list.filter(isSampleRow)
  const byPid = new Map(valid.map((row) => [row.pid, row]))
  const included = new Set(valid.filter((row) => isQaCommand(commandOf(row), qaExecutable)).map((row) => row.pid))
  let grew = true
  while (grew) {
    grew = false
    for (const row of valid) {
      if (included.has(row.pid) || !included.has(row.ppid)) continue
      if (isBareShippingExe(commandOf(row)) && !ancestorHasSameExe(row, byPid, included)) continue
      included.add(row.pid)
      grew = true
    }
  }
  if (list.some((row) => !included.has(row.pid) && isBareShippingExe(commandOf(row)))) {
    return { ok: false, reason: 'production-identity' }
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

function idleLines(samples, host = 'darwin') {
  const check =
    host === 'win32'
      ? WINDOWS_IDLE_CHECK
      : 'node scripts/perf/sample-metis.mjs --scenario idle --seconds 300'
  const saw = sawProcess(samples)
  const windowMs = observedWindowMs(samples)
  if (!saw || windowMs < FIVE_MIN_MS) {
    const missing = host === 'win32' && !saw && windowMs >= FIVE_MIN_MS
    const status = missing ? 'fail' : 'unknown'
    const detail = missing ? 'QA process was not in the sample' : 'need a 5 min sample of the QA build'
    return [line('idle-cpu', status, detail, check), line('idle-rss', status, detail, check)]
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
  const check =
    host === 'win32'
      ? 'node scripts/perf/sample-metis.mjs --scenario listening --seconds 3600 --host win32 --exe <qa-exe>'
      : `node scripts/perf/sample-metis.mjs --scenario listening --seconds 3600 --host ${host}`
  const cap = host === 'win32' ? BUDGET.listeningCpuAvgMaxWindows : BUDGET.listeningCpuAvgMaxApple
  const lines = []
  const saw = sawProcess(samples)
  const summary = saw ? summarizeSeries(samples) : null
  const windowMs = observedWindowMs(samples)
  if (!saw || windowMs < FIVE_MIN_MS || !summary) {
    const missing = host === 'win32' && !saw && windowMs >= FIVE_MIN_MS
    const status = missing ? 'fail' : 'unknown'
    const detail = missing ? 'QA process was not in the sample' : 'need a 5 min sample of the QA build'
    lines.push(line('listening-cpu', status, detail, check))
    lines.push(line('listening-rss', status, detail, check))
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
  const leakMissing = host === 'win32' && !saw && windowMs >= HOUR_MS
  lines.push(
    line(
      'listening-leak',
      leakReady ? (growth > BUDGET.leakBytesPerHourMax ? 'fail' : 'pass') : leakMissing ? 'fail' : 'unknown',
      leakReady ? `growth ${growth}` : leakMissing ? 'QA process was not in the sample' : 'need a 60 min sample',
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
  const host = report?.host === 'win32' ? 'win32' : 'darwin'
  let lines
  if (scenario === 'idle') lines = idleLines(samples, host)
  else if (scenario === 'listening') lines = listeningLines(report ?? {}, samples)
  else if (scenario === 'dictation') lines = dictationLines(report ?? {})
  else if (scenario === 'launch') lines = launchLines(report ?? {})
  else lines = [line('scenario', 'unknown', 'unknown scenario', 'pass --scenario')]
  return { status: overall(lines), lines }
}

export async function collectSamples({ seconds, listProcesses, sleep, now, qaExecutable = '' }) {
  if (!Number.isInteger(seconds) || seconds < 1) throw new Error('seconds must be a positive integer')
  const samples = []
  for (let index = 0; index < seconds; index += 1) {
    if (index > 0) await sleep(SAMPLE_INTERVAL_MS)
    const selected = selectMetisTree(await listProcesses(), { qaExecutable })
    if (!selected.ok) return selected
    samples.push({ atMs: now(), processes: selected.processes })
  }
  return { ok: true, samples }
}
