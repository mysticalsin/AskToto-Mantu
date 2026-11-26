import type { TranscriptChunk } from '../core/types'
import type { MeetingMetrics } from './metrics'
import type { MeetingNotes } from './notes'

export interface MeetingGap {
  fromAt: number
  /** null when the gap never closed (the meeting ended while paused). */
  toAt: number | null
  reason: string
}
export interface ExportInput {
  title: string
  startedAt: number
  notes: MeetingNotes
  segments: TranscriptChunk[]
  gaps: MeetingGap[]
  metrics: MeetingMetrics
}

const pad = (n: number): string => String(n).padStart(2, '0')
export function utcHHMM(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}
const pct = (r: number): string => `${(r * 100).toFixed(1)}%`
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')

export function exportMarkdown(input: ExportInput): string {
  const { notes, metrics } = input
  const out: string[] = []
  out.push(`# ${input.title}`, '')
  out.push('## Overview', '', notes.overview || '_No overview._', '')
  out.push('## Key points', '')
  if (notes.keyPoints.length === 0) out.push('_None._')
  for (const k of notes.keyPoints) {
    out.push(`- **${k.topic}**${k.speaker ? ` (${k.speaker})` : ''}: ${k.text}`)
  }
  out.push('', '## Action items', '')
  if (notes.actionItems.length === 0) out.push('_None._')
  for (const a of notes.actionItems) out.push(`- [ ] ${a.text} (owner: ${a.owner ?? 'Unassigned'})`)

  out.push('', '## Metrics', '')
  out.push('| Speaker | Talk ratio | Pace (wpm) | Questions |', '| --- | --- | --- | --- |')
  for (const s of metrics.speakers) {
    out.push(`| ${cell(s.speaker)} | ${pct(s.talkRatio)} | ${s.paceWpm} | ${s.questions} |`)
  }
  out.push('', `- Overall pace: ${metrics.overallPaceWpm} wpm`, `- Questions asked: ${metrics.questions}`)
  out.push(
    metrics.longestMonologue
      ? `- Longest monologue: ${metrics.longestMonologue.speaker}, ${mmss(metrics.longestMonologue.ms)}`
      : '- Longest monologue: none'
  )

  out.push('', '## Gaps', '')
  if (input.gaps.length === 0) out.push('_No gaps._')
  for (const g of input.gaps) {
    out.push(
      g.toAt === null
        ? `- Notes paused from ${utcHHMM(g.fromAt)} (Métis did not reconnect)`
        : `- Notes paused ${utcHHMM(g.fromAt)}–${utcHHMM(g.toAt)} (Métis reconnected)`
    )
  }

  out.push('', '## Transcript', '')
  const ordered = [...input.segments].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq)
  if (ordered.length === 0) out.push('_Empty._')
  for (const s of ordered) {
    out.push(`**[${mmss(s.startMs - input.startedAt)}] ${s.speaker ?? 'Unknown'}:** ${s.text}`, '')
  }
  return `${out.join('\n').trimEnd()}\n`
}
