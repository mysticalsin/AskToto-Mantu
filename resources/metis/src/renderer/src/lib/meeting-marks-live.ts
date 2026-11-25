import { cleanMarkNote, withMark, type MeetingMark } from '@shared/meeting-marks'

/**
 * The marked moments of the meeting that is running, or just ended, in this window. The bar writes them; Review reads
 * them for a meeting that has no saved file yet. Each mark is also reported to main, which writes it into the saved
 * meeting. A new meeting (another `startedAt`) starts a fresh list. Instants and one-line notes only, never transcript.
 */
interface LiveMarks {
  startedAt: number
  marks: readonly MeetingMark[]
}

let current: LiveMarks | null = null
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const listener of [...listeners]) listener()
}

function report(startedAt: number, mark: MeetingMark): void {
  try {
    const bridge = (window as unknown as { toto?: { meetingMarkSet?: (r: { startedAt: number; mark: MeetingMark }) => Promise<boolean> } }).toto
    void bridge?.meetingMarkSet?.({ startedAt, mark })?.catch(() => undefined)
  } catch {
    // Bookkeeping must never disturb the meeting.
  }
}

export const liveMeetingMarks = {
  get: (): LiveMarks | null => current,
  /** Marks this instant, with an optional one-line note. Returns the mark, or null when there is no meeting start. */
  add(startedAt: number, note = '', at = Date.now()): MeetingMark | null {
    if (!Number.isFinite(startedAt) || startedAt <= 0) return null
    const mark: MeetingMark = { t: Math.round(at), note: cleanMarkNote(note) }
    current = { startedAt, marks: withMark(current?.startedAt === startedAt ? current.marks : [], mark) }
    emit()
    report(startedAt, mark)
    return mark
  },
  /** Gives the mark at `t` its note. */
  setNote(startedAt: number, t: number, note: string): void {
    if (current?.startedAt !== startedAt || !current.marks.some((m) => m.t === t)) return
    const mark: MeetingMark = { t, note: cleanMarkNote(note) }
    current = { startedAt, marks: withMark(current.marks, mark) }
    emit()
    report(startedAt, mark)
  },
  /** The marks of this meeting, oldest first. */
  forMeeting: (startedAt: number | null | undefined): readonly MeetingMark[] =>
    current && current.startedAt === startedAt ? current.marks : [],
  clear(): void {
    if (current === null) return
    current = null
    emit()
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}
