/**
 * Marked moments: a bookmark the owner drops during a meeting, with an optional one-line note. A mark is a wall-clock
 * instant (`t`, the same clock a transcript line uses) and a short note. It carries no transcript text. The live
 * window keeps them for the Review timeline; main keeps them for the saved meeting, keyed by the meeting's `startedAt`.
 */
import { z } from 'zod'

export const MEETING_MARKS_IPC = { set: 'meeting-marks:set' } as const
export const MARK_NOTE_MAX = 120
export const MARKS_MAX = 100

export const MeetingMarkSchema = z.object({ t: z.number().int().positive(), note: z.string().max(MARK_NOTE_MAX) }).strict()
export type MeetingMark = z.infer<typeof MeetingMarkSchema>

/** One mark to add or to give a note: the same `t` for the same meeting replaces the earlier note. */
export const MeetingMarkSetSchema = z.object({ startedAt: z.number().int().positive(), mark: MeetingMarkSchema }).strict()
export type MeetingMarkSet = z.infer<typeof MeetingMarkSetSchema>

/** One line, trimmed, capped. Anything that is not text is an empty note. */
export function cleanMarkNote(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MARK_NOTE_MAX) : ''
}

/** The marks with `mark` added, or its note replaced when one at that instant exists. Oldest first, capped. */
export function withMark(marks: readonly MeetingMark[], mark: MeetingMark): MeetingMark[] {
  const rest = marks.filter((m) => m.t !== mark.t)
  return [...rest, mark].sort((a, b) => a.t - b.t).slice(-MARKS_MAX)
}
