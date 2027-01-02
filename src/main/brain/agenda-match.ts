/** Which calendar event a recording was. Nothing here guesses: the recording was booked as its event when it started. */
import { createHash } from 'node:crypto'
import type { AgendaMemoryRecord } from '@shared/brain'
import { localDay } from '@shared/brain-decision-labels'
import { cleanField, onlyEvent, recordingMark, recordingsOf } from './agenda-covered'
import { normNameKey } from './agenda-text'

const HOUR_MS = 3_600_000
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

/** An event as it may be shown. An earlier version, also one that runs on another computer now, ties meetings by likeness,
 *  even to the event of another week. Such a tie is not shown, nor its words. Its mark stays: if that meeting is
 *  confidential, it still hides the event. The store itself keeps the name, for a removal to find. */
export function shownEvent(rec: AgendaMemoryRecord): AgendaMemoryRecord {
  const file = rec.linkedMeetingFile
  const recordings = recordingsOf(rec)
  if (!file || recordings.includes(recordingMark(file))) return rec
  return { ...onlyEvent(rec), recordings: [...recordings, recordingMark(file)] }
}

/** What a look at the calendar found: the events it holds, those that are private, those that are cancelled or declined,
 *  and the time for which that is everything. */
export interface CalendarLook {
  held: ReadonlySet<string>
  hidden: ReadonlySet<string>
  off: ReadonlySet<string>
  whole?: { since: number; until: number }
}

/** The stored events that are still in the calendar. A private one goes, unless an open one has the same start and title.
 *  One that is cancelled or declined, or missing from the time that was looked at whole (called off, moved or renamed),
 *  stays only if it was recorded, because then it took place. `isBooked` knows a recording before it is read. */
export function stillInCalendar(
  records: readonly AgendaMemoryRecord[],
  { held, hidden, off, whole }: CalendarLook,
  isBooked: (id: string) => boolean
): AgendaMemoryRecord[] {
  return records.filter((rec) => {
    if (held.has(rec.id) || hidden.has(rec.id)) return held.has(rec.id)
    if (isBooked(rec.id) || recordingsOf(rec).length > 0) return true
    return !off.has(rec.id) && !(whole && rec.startMs >= whole.since && rec.startMs < whole.until)
  })
}

/** An event with one more recording. It shows the words of a recording only while that is its only one: a call just before
 *  a meeting, or during one that did not take place, is booked as that meeting too, and nobody can tell which it was. */
export function withRecording(
  rec: AgendaMemoryRecord,
  file: string,
  words: { topics: string[]; summary: string } | null,
  isStored: (mark: string) => boolean
): AgendaMemoryRecord {
  const mark = recordingMark(file)
  const others = recordingsOf(rec).filter((other) => other !== mark)
  const event = { ...onlyEvent(rec), recordings: [...others, mark] }
  if (!words || others.some(isStored)) return event
  return {
    ...event,
    linkedMeetingFile: file,
    ...(words.topics.length > 0 ? { coveredTopics: words.topics } : {}),
    ...(words.summary ? { coveredSummary: words.summary } : {})
  }
}
