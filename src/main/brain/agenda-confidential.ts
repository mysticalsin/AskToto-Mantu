/**
 * Which past events belong to a confidential recording, so that they are shown nowhere. One note for each such recording:
 * when it began, as an instant, and the event it was booked as. The note outlives the meeting, is right in every time
 * zone, and also covers an event that was renamed, or read from the calendar later.
 */
import type { AgendaMemoryRecord } from '@shared/brain'
import { hasMeetingFlag, readMeetingFields } from '../features/meetings/meeting-document'
import { beganAt, during, recordingMark, recordingsOf } from './agenda-covered'

export interface ConfidentialNote {
  mark: string
  at?: number
  event?: string
}

/** What a saved meeting says about its event. */
export interface SavedMeeting {
  /** The event it was booked as when it began (agendaEventId). */
  event?: string
  began?: number
  confidential?: boolean
}

export function savedMeeting(text: string): SavedMeeting {
  const { calendar_event: event, date = '' } = readMeetingFields(text)
  const began = /T\d\d:\d\d/.test(date) ? Date.parse(date) : Number.NaN
  const confidential = hasMeetingFlag(text, 'confidential')
  return { ...(event ? { event } : {}), ...(began ? { began } : {}), confidential }
}

/** The notes with one for this recording. What is known already is never replaced by a guess from the file's name. */
export function withNote(
  notes: readonly ConfidentialNote[],
  file: string,
  saved: SavedMeeting = {}
): readonly ConfidentialNote[] {
  const mark = recordingMark(file)
  const known = notes.find((note) => note.mark === mark)
  const at = saved.began ?? known?.at ?? (beganAt(file) || undefined)
  const event = saved.event ?? known?.event
  if (known && known.at === at && known.event === event) return notes
  return [...notes.filter((note) => note !== known), { mark, ...(at ? { at } : {}), ...(event ? { event } : {}) }]
}

export function withoutNote(notes: readonly ConfidentialNote[], file: string): readonly ConfidentialNote[] {
  const mark = recordingMark(file)
  return notes.some((note) => note.mark === mark) ? notes.filter((note) => note.mark !== mark) : notes
}

/** Notes for the meetings that are confidential and have none: nothing read them yet, or an earlier version did. All that
 *  is known of them is the time in the name of the file, on the clock of this computer. */
export function notYetNoted(
  files: ReadonlySet<string> | undefined,
  notes: readonly ConfidentialNote[]
): readonly ConfidentialNote[] {
  const noted = new Set(notes.map((note) => note.mark))
  const all = [...(files ?? [])].map((file) => ({ mark: recordingMark(file), at: beganAt(file) }))
  return all.filter((note) => !noted.has(note.mark))
}

/** The event a noted recording was booked as, and any that ran when it began. */
export function hiddenBy(rec: AgendaMemoryRecord, notes: readonly ConfidentialNote[]): boolean {
  if (notes.length === 0) return false
  const marks = recordingsOf(rec)
  return notes.some(
    ({ mark, at, event }) => event === rec.id || marks.includes(mark) || (at !== undefined && during(rec, at))
  )
}

export function parseNotes(raw: unknown): ConfidentialNote[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((note: Partial<ConfidentialNote> | null): ConfidentialNote[] => {
    if (typeof note?.mark !== 'string') return []
    const at = typeof note.at === 'number' && Number.isFinite(note.at) ? { at: note.at } : {}
    return [{ mark: note.mark, ...at, ...(typeof note.event === 'string' ? { event: note.event } : {}) }]
  })
}
