/** Which calendar event a recording was. Nothing here guesses: the recording was booked as its event when it started. */
import { createHash } from 'node:crypto'
import type { AgendaMemoryRecord } from '@shared/brain'
import { localDay } from '@shared/brain-decision-labels'
import { cleanField, recordingMark, recordingsOf } from './agenda-covered'
import { normNameKey } from './agenda-text'

const HOUR_MS = 3_600_000
/** A recording that starts this long before an event is booked as it (ACTIVE_MEETING_LEAD_MS). */
const LEAD_MS = 5 * 60_000
export const MAX_SUBJECT_CHARS = 140

/** The day of an event as the person's calendar shows it. A whole-day event starts at midnight, but the calendar does not
 *  say in which time zone: thirteen hours later it is that same day in UTC for every zone from Hawaii to New Zealand. */
export function eventDay(ev: { startMs: number; allDay?: boolean }): string {
  if (!ev.allDay) return localDay(new Date(ev.startMs))
  return new Date(ev.startMs + 13 * HOUR_MS).toISOString().slice(0, 10)
}

/** The name an event has in the calendar memory: its minute and its title, so that reading it again changes nothing. */
export function agendaEventId(ev: { subject: string; startMs: number }): string {
  const key = `${Math.floor(ev.startMs / 60_000)}:${normNameKey(cleanField(ev.subject, MAX_SUBJECT_CHARS))}`
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

/** Whether what an event shows of a recording may stand there. Earlier versions tied by likeness, also to the event of
 *  another week: such a tie counts only when the recording, whose file name starts with its local time, began then. */
export function tieHolds(rec: AgendaMemoryRecord, file = rec.linkedMeetingFile): boolean {
  if (!file || rec.recordings) return true
  const at = /^(\d{4}-\d\d-\d\d)_(\d\d)(\d\d)/.exec(file)
  const began = at ? new Date(`${at[1]}T${at[2]}:${at[3]}:00`).getTime() : Number.NaN
  return !rec.allDay && began >= rec.startMs - LEAD_MS && began < rec.endMs
}

/** An event with one more recording. It shows the words of a recording only while that is its only one: a call just before
 *  a meeting, or during one that did not take place, is booked as that meeting too, and nobody can tell which it was. */
export function withRecording(
  rec: AgendaMemoryRecord,
  file: string,
  words: { topics: string[]; summary: string } | null,
  isStored: (mark: string) => boolean
): AgendaMemoryRecord {
  const { linkedMeetingFile, coveredTopics, coveredSummary, ...event } = rec
  const mark = recordingMark(file)
  const others = (tieHolds(rec) ? recordingsOf(rec) : []).filter((other) => other !== mark)
  const recordings = [...others, mark]
  if (!words || others.some(isStored)) return { ...event, recordings }
  return {
    ...event,
    recordings,
    linkedMeetingFile: file,
    ...(words.topics.length > 0 ? { coveredTopics: words.topics } : {}),
    ...(words.summary ? { coveredSummary: words.summary } : {})
  }
}
