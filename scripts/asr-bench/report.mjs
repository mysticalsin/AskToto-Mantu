/** Aggregate a bench run into JSON and Markdown. No filesystem paths are kept. */

import { fixtureDiarization } from './diarize.mjs'
import { wordConfusions, wordErrorCounts } from './normalize.mjs'

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((p / 100) * sorted.length) - 1
  const index = Math.min(sorted.length - 1, Math.max(0, rank))
  return sorted[index]
}

export function scoreClip(reference, hypothesis) {
  const counts = wordErrorCounts(reference, hypothesis)
  const text = String(hypothesis ?? '').trim()
  return {
    ...counts,
    hypothesis: text,
    empty: text.length === 0,
    wer: counts.refWords === 0 ? (text.length === 0 ? 0 : 1) : counts.errors / counts.refWords
  }
}

function micro(rows) {
  const errors = rows.reduce((sum, row) => sum + row.errors, 0)
  const refWords = rows.reduce((sum, row) => sum + row.refWords, 0)
  return { errors, refWords, wer: refWords === 0 ? 0 : errors / refWords, clips: rows.length }
}

export function byCategory(rows) {
  const groups = new Map()
  for (const row of rows) {
    const list = groups.get(row.category) || []
    list.push(row)
    groups.set(row.category, list)
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, list]) => ({ category, ...micro(list) }))
}

/** Largest absolute category WER gap between two passes of the same engine. */
export function aaSpread(first, second) {
  const left = new Map(byCategory(first).map((row) => [row.category, row.wer]))
  const right = new Map(byCategory(second).map((row) => [row.category, row.wer]))
  const categories = [...new Set([...left.keys(), ...right.keys()])].sort()
  const by = categories.map((category) => {
    const delta = Math.abs((left.get(category) || 0) - (right.get(category) || 0))
    return { category, delta }
  })
  const overall = Math.abs(micro(first).wer - micro(second).wer)
  const maxCategory = by.reduce((max, row) => Math.max(max, row.delta), 0)
  return { overall, maxCategory, byCategory: by, spread: Math.max(overall, maxCategory) }
}

export function topConfusions(rows, limit = 15) {
  const counts = new Map()
  for (const row of rows) {
    for (const pair of wordConfusions(row.reference, row.hypothesis, 100)) {
      const key = `${pair.reference}\u0000${pair.hypothesis}`
      counts.set(key, (counts.get(key) || 0) + pair.count)
    }
  }
  return [...counts.entries()]
    .map(([key, count]) => {
      const [reference, hypothesis] = key.split('\u0000')
      return { reference, hypothesis, count }
    })
    .sort((a, b) => b.count - a.count || a.reference.localeCompare(b.reference))
    .slice(0, limit)
}

function round(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return null
  return Math.round(value * 10000) / 10000
}

export function buildReport(input) {
  const rows = input.rows.map((row) => ({
    id: row.id,
    category: row.category,
    wer: round(row.wer),
    cer: round(row.cer),
    errors: row.errors,
    refWords: row.refWords,
    latencyMs: round(row.latencyMs),
    audioSec: round(row.audioSec),
    rtf: round(row.rtf),
    empty: row.empty,
    hypothesis: row.hypothesis
  }))
  const categories = byCategory(input.rows).map((row) => ({
    category: row.category,
    wer: round(row.wer),
    clips: row.clips,
    errors: row.errors,
    refWords: row.refWords
  }))
  const latency = rows.map((row) => row.latencyMs).filter((value) => Number.isFinite(value))
  const rtfValues = rows.map((row) => row.rtf).filter((value) => Number.isFinite(value))
  const audio = rows.reduce((sum, row) => sum + (row.audioSec || 0), 0)
  const decodeSec = rows.reduce((sum, row) => sum + (row.latencyMs || 0) / 1000, 0)
  return {
    engine: 'parakeet-careful-pass',
    model: input.model,
    clips: rows,
    categories,
    overall: { ...micro(input.rows), wer: round(micro(input.rows).wer) },
    latencyMs: { p50: round(percentile(latency, 50)), p95: round(percentile(latency, 95)) },
    rtf: {
      mean: round(rtfValues.length === 0 ? null : rtfValues.reduce((sum, value) => sum + value, 0) / rtfValues.length),
      overall: round(audio === 0 ? null : decodeSec / audio)
    },
    confusions: topConfusions(input.rows),
    aa: input.aa
      ? {
          spread: round(input.aa.spread),
          overall: round(input.aa.overall),
          maxCategory: round(input.aa.maxCategory),
          byCategory: input.aa.byCategory.map((row) => ({ category: row.category, delta: round(row.delta) }))
        }
      : null,
    diarization:
      input.diarization !== undefined
        ? input.diarization
        : input.speakers
          ? fixtureDiarization(input.speakers, input.embeddings)
          : null
  }
}

function pct(value) {
  if (value === null || value === undefined) return 'n/a'
  return `${(value * 100).toFixed(2)}%`
}

export function renderMarkdown(report) {
  const lines = [
    '# ASR accuracy bench',
    '',
    `Engine: ${report.engine}. Model: ${report.model}.`,
    '',
    `Overall WER ${pct(report.overall.wer)} on ${report.overall.clips} clips.`,
    `Latency p50 ${report.latencyMs.p50} ms, p95 ${report.latencyMs.p95} ms.`,
    `Real-time factor mean ${report.rtf.mean}, overall ${report.rtf.overall}.`,
    ''
  ]
  if (report.aa) {
    lines.push(
      `A/A spread ${pct(report.aa.spread)} (overall ${pct(report.aa.overall)}, ` +
        `max category ${pct(report.aa.maxCategory)}).`,
      'A later change counts as better only when its WER delta exceeds this spread.',
      ''
    )
  } else {
    lines.push('A/A was not run.', '')
  }
  lines.push('| Category | Clips | WER |', '| --- | --- | --- |')
  for (const row of report.categories) lines.push(`| ${row.category} | ${row.clips} | ${pct(row.wer)} |`)
  lines.push('', '| Clip | Category | WER | CER | ms | RTF | Empty |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const row of report.clips) {
    const empty = row.empty ? 'yes' : 'no'
    const cells = [row.id, row.category, pct(row.wer), pct(row.cer), row.latencyMs, row.rtf, empty]
    lines.push(`| ${cells.join(' | ')} |`)
  }
  if (report.diarization) {
    const der = report.diarization
    if (der.unavailable || der.separatedDer == null) {
      lines.push(
        `Diarization unavailable on ${der.voices.length} voices ` +
          `(single-label baseline ${pct(der.collapsedDer)}).`,
        ''
      )
    } else {
      lines.push(
        `Diarization error ${pct(der.separatedDer)} on ${der.voices.length} voices ` +
          `(single-label baseline ${pct(der.collapsedDer)}, A/A spread ${pct(der.aaSpread)}).`,
        ''
      )
    }
  }
  lines.push('', '## Top word confusions', '')
  if (report.confusions.length === 0) lines.push('None.')
  else {
    lines.push('| Reference | Hypothesis | Count |', '| --- | --- | --- |')
    for (const row of report.confusions) lines.push(`| ${row.reference} | ${row.hypothesis} | ${row.count} |`)
  }
  lines.push('')
  return lines.join('\n')
}

export function assertReportHasNoHome(report, home) {
  const dumped = JSON.stringify(report)
  if (home && dumped.includes(home)) throw new Error('The bench report contains a home path.')
}
