/**
 * The text a meeting leaves on a past agenda record (topics and summary): how it is made and how it is taken back.
 */
import { createHash } from 'node:crypto'
import type { AgendaMemoryRecord, MeetingExtraction } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { redactSecrets } from '@shared/redact'
import { extractionSlug } from './inputs'
import { listMeetingExtractions } from './store'

const MAX_TOPICS_PER_RECORD = 6
const MAX_SUMMARY_CHARS = 180

export function cleanField(raw: string | undefined | null, maxLen: number): string {
  if (!raw) return ''
  return redactSecrets(String(raw)).replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

export function summarizeExtraction(x: MeetingExtraction): { topics: string[]; summary: string } {
  const topics = (x.topics ?? [])
    .map((t) => cleanField(t, 48))
    .filter(Boolean)
    .slice(0, MAX_TOPICS_PER_RECORD)
  const parts: string[] = []
  for (const sig of (x.signals ?? []).slice(0, 2)) {
    const stmt = cleanField(sig.statement, 80)
    if (stmt) parts.push(stmt)
  }
  for (const c of (x.commitments ?? []).slice(0, 1)) {
    const text = cleanField(c.text, 70)
    if (text) parts.push(`${cleanField(c.by, 24) || 'Action'}: ${text}`)
  }
  const rawSummary = parts.length > 0 ? parts.join('; ') : topics.join(', ')
  // Keep single-sentence punctuation so Live Coach `inlineCite` never splits mid-summary.
  const summary = cleanField(rawSummary.replace(/[.!?]+\s+/g, '; ').replace(/[.!?]+$/, ''), MAX_SUMMARY_CHARS)
  return { topics, summary }
}

const markOf = (slug: string): string => createHash('sha256').update(slug).digest('hex').slice(0, 16)

/** What an event keeps of each recording it had: enough to know the recording again, not its name, which holds its title. */
export const recordingMark = (file: string): string => markOf(extractionSlug(file))

/** The marks of an event's recordings. One that an earlier version tied has only the name of its file. */
export function recordingsOf(rec: AgendaMemoryRecord): string[] {
  return rec.recordings ?? (rec.linkedMeetingFile ? [recordingMark(rec.linkedMeetingFile)] : [])
}

/** The marks of the recordings that the brain holds now. */
export const storedMarks = (s: Settings): Set<string> => new Set(listMeetingExtractions(s).map(markOf))

/**
 * Removes the text and the name taken from `file`, and what no stored meeting stands behind (no source, or one deleted
 * before this cleanup existed). Nobody types these fields, so dropping them loses nothing a person wrote. The mark of the
 * recording stays: it is what keeps the event of a confidential meeting hidden at read time.
 */
export function dropRetractedText(
  s: Settings,
  records: readonly AgendaMemoryRecord[],
  file: string
): { records: AgendaMemoryRecord[]; dropped: number } {
  const stored = storedMarks(s)
  let dropped = 0
  const next = records.map((rec) => {
    const { linkedMeetingFile: source, coveredTopics, coveredSummary, ...rest } = rec
    if (!source && !coveredTopics && !coveredSummary) return rec
    if (source && source !== file && stored.has(recordingMark(source))) return rec
    dropped += 1
    return source ? { ...rest, recordings: recordingsOf(rec) } : rest
  })
  return { records: next, dropped }
}
