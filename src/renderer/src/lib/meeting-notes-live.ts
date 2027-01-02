import { cleanScratchNote, NOTES_MAX, type MeetingNotesSet } from '@shared/meeting-marks'
import { liveMeetingMarks } from './meeting-marks-live'

/**
 * The scratchpad of this window. A note belongs to the meeting that runs when it is written, keyed by its `startedAt`;
 * one written between meetings waits for the next. Each change is reported to main, which writes the notes into the
 * draft and the saved meeting. Memory only.
 */
export interface MeetingNotes {
  notes: readonly string[]
  /** Main has exactly these notes for the running meeting. */
  saved: boolean
}

const MAX_MEETINGS = 16
const kept = new Map<number, readonly string[]>()
const listeners = new Set<() => void>()
let meeting: number | null = null
let pad: MeetingNotes = { notes: [], saved: false }
let sends = 0

function show(next: MeetingNotes): void {
  pad = next
  for (const listener of [...listeners]) listener()
}

function send(): void {
  const startedAt = meeting
  if (startedAt === null) return
  const nr = ++sends
  const report: MeetingNotesSet = { startedAt, notes: [...pad.notes] }
  const set = (window as unknown as { toto?: { meetingNotesSet?: (r: MeetingNotesSet) => Promise<boolean> } }).toto
    ?.meetingNotesSet
  // Called before anything else is awaited, so a draft written right after this carries the notes.
  void Promise.resolve(set?.(report))
    .then((ok) => {
      if (ok === true && nr === sends && meeting === startedAt && report.notes.length > 0)
        show({ notes: pad.notes, saved: true })
    })
    .catch(() => {})
}

function change(notes: readonly string[]): void {
  if (meeting !== null) {
    kept.delete(meeting)
    kept.set(meeting, notes)
    if (kept.size > MAX_MEETINGS) kept.delete(kept.keys().next().value!)
  }
  pad = { notes, saved: false }
  send()
  show(pad)
}

export const meetingNotes = {
  get: (): MeetingNotes => pad,
  /** The notes written in a meeting, also after the pad is emptied. */
  of: (startedAt: number): readonly string[] => kept.get(startedAt) ?? [],
  /**
   * Whether the person wrote anything in a meeting: a note, or words on a marked moment. That alone makes a draft and
   * a saved meeting. A mark without words does not.
   */
  hasOwnWords: (startedAt: number): boolean =>
    meetingNotes.of(startedAt).length > 0 || liveMeetingMarks.forMeeting(startedAt).some((mark) => mark.note !== ''),
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  add(text: string): void {
    const note = cleanScratchNote(text)
    if (note) change([...pad.notes, note].slice(-NOTES_MAX))
  },
  remove(index: number): void {
    if (index >= 0 && index < pad.notes.length) change(pad.notes.filter((_, i) => i !== index))
  },
  /** The meeting that is running. Safe to call again: it then only repeats a report main did not take. */
  attach(startedAt: number): void {
    if (!(startedAt > 0)) return
    if (startedAt === meeting) {
      if (!pad.saved && pad.notes.length > 0) send()
      return
    }
    const waiting = meeting === null ? pad.notes : []
    meeting = startedAt
    const notes = [...(kept.get(startedAt) ?? []), ...waiting].slice(-NOTES_MAX)
    if (waiting.length > 0) change(notes)
    else show({ notes, saved: notes.length > 0 })
  },
  /** The meeting is over: the pad is empty again. */
  leave(): void {
    if (meeting === null) return
    if (!pad.saved && pad.notes.length > 0) send()
    meeting = null
    show({ notes: [], saved: false })
  }
}
