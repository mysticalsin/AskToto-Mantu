import { MARKS_MAX, withMark, type MeetingMark } from '@shared/meeting-marks'

/**
 * The marked moments of each meeting still in this process. The renderer reports each mark once, keyed by the
 * meeting's `startedAt`; the save path writes them into the saved meeting. Main memory only and bounded: a mark is an
 * instant and a one-line note, never transcript text.
 */
const MAX_MEETINGS = 16
const marks = new Map<number, MeetingMark[]>()

/** Adds a mark, or replaces the note of the mark at the same instant. */
export function setMeetingMark(startedAt: number, mark: MeetingMark): void {
  const next = withMark(marks.get(startedAt) ?? [], mark)
  marks.delete(startedAt)
  marks.set(startedAt, next.slice(-MARKS_MAX))
  while (marks.size > MAX_MEETINGS) {
    const oldest = marks.keys().next().value
    if (oldest === undefined) break
    marks.delete(oldest)
  }
}

/** The marks recorded for a meeting, oldest first; empty for an ordinary meeting with none. */
export function meetingMarksFor(startedAt: number): readonly MeetingMark[] {
  return marks.get(startedAt) ?? []
}

/** Test seam. */
export function resetMeetingMarks(): void {
  marks.clear()
}
