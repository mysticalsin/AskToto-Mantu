/**
 * The text a meeting leaves on a past agenda record (topics and summary): how it is made and how it is taken back.
 */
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

/**
 * Removes the text taken from `file`, and text no stored meeting stands behind (no source, or one deleted before
 * this cleanup existed). Nobody types these two fields, so dropping them loses nothing a person wrote. The link
 * stays: it is what keeps the record of a confidential meeting hidden at read time.
 */
export function dropRetractedText(
  s: Settings,
  records: readonly AgendaMemoryRecord[],
  file: string
): { records: AgendaMemoryRecord[]; dropped: number } {
  const stored = new Set(listMeetingExtractions(s))
  let dropped = 0
  const next = records.map((rec) => {
    const { coveredTopics, coveredSummary, ...rest } = rec
    const source = rec.linkedMeetingFile
    if (!coveredTopics && !coveredSummary) return rec
    if (source && source !== file && stored.has(extractionSlug(source))) return rec
    dropped += 1
    return rest
  })
  return { records: next, dropped }
}
