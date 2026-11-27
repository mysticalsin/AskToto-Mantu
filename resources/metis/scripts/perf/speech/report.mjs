/** Turn speech-hop JSONL into p50 / p95 / max. Empty input is UNKNOWN, never a filled-in number. */
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const METRICS = [
  'emit_ms',
  'queue_wait_ms',
  'vocab_ms',
  'decode_ms',
  'retry_decodes',
  'pad_share',
  'speaker_embed_ms',
  'host_cold_ms',
  'first_partial_ms',
  'final_latency_ms',
  'release_to_text_ms',
  'key_down_to_text_ms',
  'release_to_text_cpu_ms',
  'host_cpu_ms',
  'worklet_ms_per_audio_s',
  'translation_queue_wait_ms'
]

const GROUP_KEYS = [
  'kind',
  'fixture',
  'clip',
  'partial_or_final',
  'entities',
  'cache',
  'thermal',
  'concurrent_live',
  'lines_per_min'
]

const UNKNOWN = { n: 0, p50: 'UNKNOWN', p95: 'UNKNOWN', max: 'UNKNOWN' }

function finite(values) {
  if (!Array.isArray(values)) return []
  return values.filter((value) => Number.isFinite(value))
}

/** Inclusive nearest-rank percentile. Null when the series or the rank is unusable. */
export function percentile(values, p) {
  const sorted = finite(values).sort((a, b) => a - b)
  if (sorted.length === 0 || !Number.isFinite(p) || p < 0 || p > 100) return null
  const rank = Math.ceil((p / 100) * sorted.length) - 1
  const index = Math.min(sorted.length - 1, Math.max(0, rank))
  return sorted[index]
}

/** p50, p95 and max. An empty or non-numeric series is UNKNOWN for every cell. */
export function summarize(values) {
  const series = finite(values)
  if (series.length === 0) return { ...UNKNOWN }
  return {
    n: series.length,
    p50: percentile(series, 50),
    p95: percentile(series, 95),
    max: series.reduce((best, value) => (value > best ? value : best), series[0])
  }
}

/**
 * One serial decode pump, the same rule as the renderer's single in-flight window for both channels.
 * A bad service time stays null and does not move the pump.
 */
export function queueWaits(events) {
  if (!Array.isArray(events)) return null
  const ordered = events.map((event, index) => ({ event, index })).sort((left, right) => {
    const a = Number.isFinite(left.event?.arrivalMs) ? left.event.arrivalMs : Number.POSITIVE_INFINITY
    const b = Number.isFinite(right.event?.arrivalMs) ? right.event.arrivalMs : Number.POSITIVE_INFINITY
    return a - b || left.index - right.index
  })
  let free = 0
  const waits = new Array(events.length)
  for (const item of ordered) {
    const arrivalMs = item.event?.arrivalMs
    const serviceMs = item.event?.serviceMs
    if (!Number.isFinite(arrivalMs) || !Number.isFinite(serviceMs) || serviceMs < 0) {
      waits[item.index] = { ...item.event, queueWaitMs: null }
      continue
    }
    const queueWaitMs = Math.max(0, free - arrivalMs)
    free = arrivalMs + queueWaitMs + serviceMs
    waits[item.index] = { ...item.event, queueWaitMs }
  }
  return waits
}

function hops(values) {
  if (!values.every((value) => Number.isFinite(value) && value >= 0)) return null
  return values.reduce((sum, value) => sum + value, 0)
}

/** Speech onset to first non-empty partial. A missing hop is null, not zero. */
export function firstPartialMs(parts) {
  if (!parts) return null
  return hops([parts.emitMs, parts.queueWaitMs, parts.vocabMs, parts.decodeMs, parts.embedMs])
}

/** Speech offset to settled final. A missing hop is null, not zero. */
export function finalLatencyMs(parts) {
  if (!parts) return null
  return hops([parts.afterOffsetMs, parts.queueWaitMs, parts.vocabMs, parts.decodeMs, parts.embedMs])
}

function formatNum(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'UNKNOWN'
  return String(Math.round(value * 1000) / 1000)
}

function groupOf(record) {
  const parts = []
  for (const key of GROUP_KEYS) {
    if (record[key] !== undefined && record[key] !== null) parts.push(`${key}=${record[key]}`)
  }
  return parts.join(' ') || '(none)'
}

function machineLine(records) {
  const machine = records.find((record) => record.kind === 'machine' && typeof record.chip === 'string')
  if (!machine || !Number.isFinite(machine.cores) || !Number.isFinite(machine.ram_gb)) return 'Machine: UNKNOWN'
  return `Machine: ${machine.chip}, ${machine.cores} cores, ${machine.ram_gb} GB`
}

function parseRecords(jsonl) {
  const records = []
  const text = typeof jsonl === 'string' ? jsonl : ''
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      delete parsed.text
      delete parsed.transcript
      delete parsed.words
      records.push(parsed)
    } catch {
      // A broken line contributes nothing. It must not become a zero.
    }
  }
  return records
}

/** Markdown table. Transcript fields are dropped. No samples means UNKNOWN. */
export function renderReport(jsonl) {
  const records = parseRecords(jsonl)
  const groups = new Map()
  for (const record of records) {
    if (record.kind === 'machine') continue
    const group = groupOf(record)
    const present = METRICS.filter((metric) => Object.prototype.hasOwnProperty.call(record, metric))
    if (group === '(none)' && present.length === 0) continue
    let bucket = groups.get(group)
    if (!bucket) {
      bucket = new Map()
      groups.set(group, bucket)
    }
    for (const metric of present) {
      if (!bucket.has(metric)) bucket.set(metric, [])
      if (typeof record[metric] === 'number') bucket.get(metric).push(record[metric])
    }
  }
  const lines = [
    '# Speech hop report',
    '',
    machineLine(records),
    '',
    '| Group | Metric | n | p50 | p95 | max |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  ]
  const rows = []
  for (const [group, metrics] of groups) {
    for (const [metric, values] of metrics) {
      const summary = summarize(values)
      const p50 = formatNum(summary.p50)
      const p95 = formatNum(summary.p95)
      const max = formatNum(summary.max)
      rows.push(`| ${group} | ${metric} | ${summary.n} | ${p50} | ${p95} | ${max} |`)
    }
  }
  if (rows.length === 0) rows.push('| (none) | (none) | 0 | UNKNOWN | UNKNOWN | UNKNOWN |')
  lines.push(...rows)
  const shares = new Map()
  for (const record of records) {
    if (typeof record.retry_decodes !== 'number' || !Number.isFinite(record.retry_decodes)) continue
    const group = groupOf(record)
    const share = shares.get(group) ?? { n: 0, hit: 0 }
    share.n += 1
    if (record.retry_decodes > 0) share.hit += 1
    shares.set(group, share)
  }
  if (shares.size > 0) {
    lines.push('')
    for (const [group, share] of shares) {
      const ratio = share.n === 0 ? 'UNKNOWN' : formatNum(share.hit / share.n)
      lines.push(`retry_share ${group}: ${ratio} (${share.hit}/${share.n})`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

function runningAsCli() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (runningAsCli()) {
  const file = process.argv[2]
  const text = file ? readFileSync(file, 'utf8') : ''
  process.stdout.write(renderReport(text))
}
