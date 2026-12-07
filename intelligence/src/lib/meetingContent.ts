import type { GraphEdge, GraphNode } from '../types/data'
import { slug } from './slug.ts'

/** Same pace the note-taking estimate uses elsewhere: one minute per 180 words, at least one
 *  minute when any real words exist. A missing count stays zero. Never a flat per-meeting guess. */
const NOTE_TAKING_WPM = 180

export interface MeetingContent {
  wordCount?: number
  note?: string
  hasTranscript?: true
}

export interface SignaledMeeting {
  slug?: string
  file?: string
  wordCount?: number
  note?: string
  hasTranscript?: boolean
}

export interface MeetingSignalInput {
  word_count?: number
  summary?: string
  note?: string
  feedback?: ReadonlyArray<{ note?: string }>
  signals?: ReadonlyArray<{ quote?: string; statement?: string }>
  commitments?: ReadonlyArray<{ quote?: string; text?: string }>
  people?: ReadonlyArray<{ name?: string }>
  topics?: ReadonlyArray<string>
  account?: { name?: string } | null
  deal?: { name?: string } | null
  call_metrics?: { words_you?: number; words_others?: number }
}

interface Cited {
  meeting?: string
  quote?: string
  note?: string
}

export interface MeetingEvidenceSources {
  deals: ReadonlyArray<{
    signals?: ReadonlyArray<Cited>
    commitments?: ReadonlyArray<Cited>
    feedback?: ReadonlyArray<Cited>
    missed_signals?: ReadonlyArray<Cited>
  }>
  people: ReadonlyArray<{ commitments?: ReadonlyArray<Cited> }>
  accounts: ReadonlyArray<{
    win_reasons?: ReadonlyArray<Cited>
    loss_reasons?: ReadonlyArray<Cited>
  }>
}

function positiveCount(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value
}

export function wordsIn(text: string | undefined | null): number {
  const trimmed = (text ?? '').trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function minutesFromWords(words: number): number {
  if (!Number.isFinite(words) || words <= 0) return 0
  return Math.max(1, Math.round(words / NOTE_TAKING_WPM))
}

function uniqueText(parts: ReadonlyArray<string | undefined>): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    const text = (part ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out.join('\n')
}

function metricWords(metrics: MeetingSignalInput['call_metrics']): number {
  if (!metrics) return 0
  return (positiveCount(metrics.words_you) ?? 0) + (positiveCount(metrics.words_others) ?? 0)
}

function rememberQuote(quoted: Set<string>, meeting: string | undefined, quote: string | undefined): void {
  if (!meeting || wordsIn(quote) === 0) return
  quoted.add(meeting)
}

function rememberNote(notes: Map<string, string[]>, meeting: string | undefined, note: string | undefined): void {
  const text = (note ?? '').trim()
  if (!meeting || !text) return
  const list = notes.get(meeting) ?? []
  list.push(text)
  notes.set(meeting, list)
}

/** Notes and verbatim quotes already stored on deals, people, and accounts, keyed by meeting file. */
export function evidenceForMeetings(input: MeetingEvidenceSources): {
  notesFor: (file: string) => string[]
  hasQuote: (file: string) => boolean
} {
  const notes = new Map<string, string[]>()
  const quoted = new Set<string>()
  for (const deal of input.deals) {
    for (const signal of deal.signals ?? []) rememberQuote(quoted, signal.meeting, signal.quote)
    for (const commitment of deal.commitments ?? []) rememberQuote(quoted, commitment.meeting, commitment.quote)
    for (const feedback of deal.feedback ?? []) {
      rememberNote(notes, feedback.meeting, feedback.note)
      rememberQuote(quoted, feedback.meeting, feedback.quote)
    }
    for (const missed of deal.missed_signals ?? []) rememberQuote(quoted, missed.meeting, missed.quote)
  }
  for (const person of input.people) {
    for (const commitment of person.commitments ?? []) rememberQuote(quoted, commitment.meeting, commitment.quote)
  }
  for (const account of input.accounts) {
    for (const reason of account.win_reasons ?? []) rememberQuote(quoted, reason.meeting, reason.quote)
    for (const reason of account.loss_reasons ?? []) rememberQuote(quoted, reason.meeting, reason.quote)
  }
  return {
    notesFor: (file) => notes.get(file) ?? [],
    hasQuote: (file) => quoted.has(file)
  }
}

/** Copy a word count, a note, or a transcript flag that already exists. Never invent a length. */
export function meetingSignal(
  meeting: MeetingSignalInput,
  notes: readonly string[],
  quoted: boolean
): MeetingContent {
  const explicit = positiveCount(meeting.word_count)
  const fromMetrics = metricWords(meeting.call_metrics)
  const wordCount = explicit ?? (fromMetrics > 0 ? fromMetrics : undefined)
  const note = uniqueText([
    meeting.note,
    meeting.summary,
    ...(meeting.feedback ?? []).map((item) => item.note),
    ...notes
  ])
  const ownQuote =
    (meeting.signals ?? []).some((item) => wordsIn(item.quote) > 0 || wordsIn(item.statement) > 0) ||
    (meeting.commitments ?? []).some((item) => wordsIn(item.quote) > 0 || wordsIn(item.text) > 0)
  const hasExtractedEntities =
    (meeting.people ?? []).some((p) => wordsIn(p?.name) > 0) ||
    (meeting.topics ?? []).some((t) => wordsIn(t) > 0) ||
    wordsIn(meeting.account?.name) > 0 ||
    wordsIn(meeting.deal?.name) > 0
  const hasTranscript = quoted || ownQuote || hasExtractedEntities || wordCount !== undefined
  const out: MeetingContent = {}
  if (wordCount !== undefined) out.wordCount = wordCount
  if (note) out.note = note
  if (hasTranscript) out.hasTranscript = true
  return out
}

export function meetingHasContent(row: SignaledMeeting): boolean {
  if (positiveCount(row.wordCount) !== undefined) return true
  if (wordsIn(row.note) > 0) return true
  return row.hasTranscript === true
}

export function minutesSavedForMeeting(row: SignaledMeeting): number {
  const counted = positiveCount(row.wordCount)
  if (counted !== undefined) return minutesFromWords(counted)
  return minutesFromWords(wordsIn(row.note))
}

export function minutesSavedForFeed(feed: readonly SignaledMeeting[]): number {
  let loose = 0
  const best = new Map<string, number>()
  for (const row of feed) {
    const minutes = minutesSavedForMeeting(row)
    const key = row.file || row.slug
    if (!key) {
      loose += minutes
      continue
    }
    const prior = best.get(key) ?? 0
    if (minutes > prior) best.set(key, minutes)
  }
  let total = loose
  for (const minutes of best.values()) total += minutes
  return total
}

export function formatSavedMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—'
  if (minutes < 60) return `${minutes} min`
  const hours = minutes / 60
  const text = minutes % 60 === 0 ? String(hours) : hours.toFixed(1)
  return `${text} h`
}

/** Drop meeting nodes that have no transcript and no note, and the edges that only touched them. */
export function graphWithoutEmptyMeetings(
  graph: { nodes: GraphNode[]; edges: GraphEdge[] },
  feed: readonly SignaledMeeting[]
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const ids = new Set<string>()
  const files = new Set<string>()
  for (const row of feed) {
    if (!meetingHasContent(row)) continue
    if (row.slug) ids.add(`meeting:${row.slug}`)
    if (row.file) {
      ids.add(`meeting:${slug(row.file)}`)
      files.add(row.file)
    }
  }
  const nodes = graph.nodes.filter((node) => {
    if (node.type !== 'meeting') return true
    if (ids.has(node.id)) return true
    return Boolean(node.ref && files.has(node.ref))
  })
  const keep = new Set(nodes.map((node) => node.id))
  const edges = graph.edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to))
  return { nodes, edges }
}
