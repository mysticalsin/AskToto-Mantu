import { MARKS_MAX, withMark, type MeetingMark } from '@shared/meeting-marks'

/**
 * The marked moments of each meeting still in this process. The renderer reports each mark once, keyed by the
 * meeting's `startedAt`; the save and draft paths write them into the meeting file. Main memory only and bounded: a
 * mark is an instant and a one-line note, never transcript text. The meeting's scratchpad notes are kept the same way.
 */
const MAX_MEETINGS = 16
const marks = new Map<number, MeetingMark[]>()
const notes = new Map<number, string[]>()

/** Keeps the newest meetings only. */
function keep<T>(map: Map<number, T>, startedAt: number, value: T): void {
  map.delete(startedAt)
  map.set(startedAt, value)
  while (map.size > MAX_MEETINGS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

/** Adds a mark, or replaces the note of the mark at the same instant. */
export function setMeetingMark(startedAt: number, mark: MeetingMark): void {
  const next = withMark(marks.get(startedAt) ?? [], mark)
  keep(marks, startedAt, next.slice(-MARKS_MAX))
}

/** The scratchpad of a meeting as the person has it now. */
export function setMeetingNotes(startedAt: number, list: readonly string[]): void {
  keep(notes, startedAt, [...list])
}

export function meetingNotesFor(startedAt: number): readonly string[] {
  return notes.get(startedAt) ?? []
}

/** The marks recorded for a meeting, oldest first; empty for an ordinary meeting with none. */
export function meetingMarksFor(startedAt: number): readonly MeetingMark[] {
  return marks.get(startedAt) ?? []
}

/** Test seam. */
export function resetMeetingMarks(): void {
  marks.clear()
  notes.clear()
}
