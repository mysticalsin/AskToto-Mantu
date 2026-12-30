/**
 * The text a meeting leaves on a past agenda record (topics and summary): how it is made and how it is taken back.
 */
import { createHash } from 'node:crypto'
import type { AgendaMemoryRecord, MeetingExtraction } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { redactSecrets } from '@shared/redact'
import { extractionSlug } from './inputs'
import { listMeetingExtractions, readIndexAsync } from './store'

const MAX_TOPICS_PER_RECORD = 6
const MAX_SUMMARY_CHARS = 180
/** A recording that starts this long before an event is booked as it (ACTIVE_MEETING_LEAD_MS). */
const LEAD_MS = 5 * 60_000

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

/** When a recording began: the name of its file starts with its local time. NaN for any other name. */
export function beganAt(file: string): number {
  const at = /^(\d{4}-\d\d-\d\d)_(\d\d)(\d\d)/.exec(file)
  return at ? new Date(`${at[1]}T${at[2]}:${at[3]}:00`).getTime() : Number.NaN
}

export const during = (rec: AgendaMemoryRecord, ms: number): boolean =>
  !rec.allDay && ms >= rec.startMs - LEAD_MS && ms < rec.endMs

/** The marks of an event's recordings. Earlier versions kept only the name of a file, and tied by likeness, also to the
 *  event of another week: such a tie counts only when that recording began during the event. */
export function recordingsOf(rec: AgendaMemoryRecord): string[] {
  if (rec.recordings) return rec.recordings
  const file = rec.linkedMeetingFile
  return file && during(rec, beganAt(file)) ? [recordingMark(file)] : []
}

/** An event with nothing of a meeting on it but the marks of its recordings. */
export function onlyEvent(rec: AgendaMemoryRecord): AgendaMemoryRecord {
  const { linkedMeetingFile, coveredTopics, coveredSummary, ...event } = rec
  const recordings = recordingsOf(rec)
  return recordings.length > 0 ? { ...event, recordings } : event
}

/** The marks of the recordings that the brain holds now. */
const storedMarks = (s: Settings): Set<string> => new Set(listMeetingExtractions(s).map(markOf))

/** Those, and the marks of the recordings it left out (a personal call, a confidential one, an interview it may not read):
 *  each was a recording of its event too. */
export async function recordedMarks(s: Settings): Promise<Set<string>> {
  const { ingested } = await readIndexAsync(s)
  const leftOut = Object.keys(ingested).filter((key) => ingested[key].skipped)
  return new Set([...storedMarks(s), ...leftOut.map(recordingMark)])
}

/**
 * Hides the event of a confidential meeting, or shows it again once the meeting is read as not confidential any more: the
 * event it was booked as, else any it began during. This is written down soon after the recording and on the same
 * computer, so it holds in every time zone and after the meeting was deleted.
 */
export function markConfidential(
  records: readonly AgendaMemoryRecord[],
  file: string,
  hide: boolean,
  bookedAs?: string
): AgendaMemoryRecord[] {
  const mark = recordingMark(file)
  const own = new Set(
    records.filter((rec) => rec.id === bookedAs || [...recordingsOf(rec), ...(rec.confidential ?? [])].includes(mark))
  )
  const began = beganAt(file)
  return records.map((rec) => {
    const marks = rec.confidential ?? []
    const hidden = hide && (own.size > 0 ? own.has(rec) : during(rec, began))
    if (marks.includes(mark) === hidden) return rec
    return { ...rec, confidential: hidden ? [...marks, mark] : marks.filter((other) => other !== mark) }
  })
}

/** Why the words of a meeting leave the calendar: its file is gone, it is confidential now, or it is only read again. */
export type Withdrawal = 'gone' | 'confidential' | 'read again'

/**
 * Removes the text taken from `file`, and text no stored meeting stands behind (no source, or one deleted before this
 * cleanup existed). Nobody types these fields, so dropping them loses nothing a person wrote. The name of a meeting that
 * is gone goes too. That of one whose file stays (confidential, or read again) is kept: by it an earlier version on
 * another computer hides the event of a confidential meeting. The marks always stay.
 */
export async function dropRetractedText(
  s: Settings,
  records: readonly AgendaMemoryRecord[],
  file: string,
  why: Withdrawal
): Promise<{ records: AgendaMemoryRecord[]; dropped: number }> {
  const stored = storedMarks(s)
  const { ingested } = await readIndexAsync(s)
  let dropped = 0
  const next = records.map((rec) => {
    const source = rec.linkedMeetingFile
    if (source && source !== file && stored.has(recordingMark(source))) return rec
    const stays = !!source && (source === file ? why !== 'gone' : source in ingested)
    if (!rec.coveredTopics && !rec.coveredSummary && (stays || !source)) return rec
    dropped += 1
    return stays ? { ...onlyEvent(rec), linkedMeetingFile: source } : onlyEvent(rec)
  })
  const hides = why === 'confidential' || ingested[file]?.skipped === 'confidential'
  return { records: hides ? markConfidential(next, file, true) : next, dropped }
}
