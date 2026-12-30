import type { ConversationMode, SaveDraftTranscriptResult, SaveMeeting, TranscriptLine } from '@shared/ipc'
import { liveMeetingMarks } from './meeting-marks-live'
import { meetingNotes } from './meeting-notes-live'

interface DraftAutosaveOptions {
  mode: ConversationMode
  getLines: () => TranscriptLine[]
  getStartedAt: () => number
  title: (lines: TranscriptLine[], mode: ConversationMode) => string
  save: (meeting: SaveMeeting) => Promise<SaveDraftTranscriptResult>
  failures: { current: number }
  warn: (value: boolean) => void
}

/** A snapshot still pending this long after it started counts as a failed save (the tick is 60 s). */
export const DRAFT_SAVE_DEADLINE_MS = 45_000

/** Snapshots inside the first minute, so a crash before the first 60 s tick does not lose the whole meeting. */
const EARLY_SNAPSHOT_MS = [10_000, 20_000, 30_000, 45_000]

/**
 * Own one listening effect's periodic folder snapshot, including warning and cleanup ownership.
 * Live accessors read the latest transcript without restarting the 60-second timer on every line.
 * Paused meetings still snapshot; only the caller's listening/mode effect starts or retires this owner.
 */
export function startDraftAutosave(options: DraftAutosaveOptions): () => void {
  let active = true
  // The meeting whose snapshot is with main, from hand-off until its promise settles. Main serialises draft writes
  // per path (one path per meeting), so a tick for that same meeting while its write is stalled would queue another
  // full-transcript payload behind it, without bound and without the user ever hearing about it. A different
  // meeting writes a different path, so an old stalled snapshot never blocks the new meeting's autosave.
  let inFlightStartedAt: number | null = null
  options.failures.current = 0
  options.warn(false)
  const recordFailure = (): void => {
    options.failures.current += 1
    // Two consecutive failures (~2 min) warn without interrupting the meeting.
    if (options.failures.current >= 2) options.warn(true)
  }
  let earlyLineCount = 0
  /** A meeting with a draft for its notes alone: it is kept up to date when the last one is removed too. */
  let notedOnly: number | null = null
  /** The person wrote something while a snapshot was with main: one more follows it. */
  let again = false
  /** The meeting the scratchpad was last told about. */
  let named = options.getStartedAt()
  const tick = (early: boolean, written = false): void => {
    if (!active) return
    const startedAt = options.getStartedAt()
    if (!written) {
      meetingNotes.attach(startedAt)
      named = startedAt
    }
    const lines = options.getLines()
    // Notes and marked words with no transcript line are written too: they are the person's own words.
    if (!lines.length && !meetingNotes.hasOwnWords(startedAt) && notedOnly !== startedAt) return
    if (!lines.length) notedOnly = startedAt
    if (written) {
      if (inFlightStartedAt === startedAt) {
        again = true
        return
      }
    } else if (early) {
      // Only a young meeting with something new, and never a failure count: the 60 s tick owns the warning.
      if (Date.now() - startedAt >= 60_000 || lines.length === earlyLineCount || inFlightStartedAt === startedAt) return
      earlyLineCount = lines.length
    }
    if (inFlightStartedAt === startedAt) {
      // This meeting's previous snapshot has not even settled: this tick cannot start, and that is a failure to save.
      recordFailure()
      return
    }
    const title = options.title(lines, options.mode)
    inFlightStartedAt = startedAt
    let timedOut = false
    const deadline = setTimeout(() => {
      timedOut = true
      if (!early && active && options.getStartedAt() === startedAt) recordFailure()
    }, DRAFT_SAVE_DEADLINE_MS)
    void options
      .save({ title, mode: options.mode, startedAt, lines, recap: '' })
      .then((result) => {
        if (!active || options.getStartedAt() !== startedAt) return
        // Retention-disabled snapshots neither claim a save nor count as a failed write.
        if (result?.status === 'disabled') return
        if (result?.status !== 'saved') {
          // A timeout already counted this snapshot as failed; do not count it twice.
          if (!timedOut && !early) recordFailure()
          return
        }
        // A good save clears any prior warning after a transient failure.
        options.failures.current = 0
        options.warn(false)
      })
      .catch(() => {
        if (!active || options.getStartedAt() !== startedAt) return
        if (!timedOut && !early) recordFailure()
      })
      .finally(() => {
        clearTimeout(deadline)
        if (inFlightStartedAt === startedAt) inFlightStartedAt = null
        if (again) {
          again = false
          tick(true, true)
        }
      })
  }
  // What the person writes goes into the draft at once: a crash must not take it.
  let notes = meetingNotes.of(named)
  let marks = liveMeetingMarks.get()
  const onWritten = (): void => {
    const next = liveMeetingMarks.get()
    const pad = meetingNotes.get().notes
    // A pad that was empty and stays empty, or marks put away at the end, are nothing the person wrote.
    if ((pad === notes || pad.length + notes.length === 0) && (next === marks || next === null)) return
    notes = pad
    marks = next
    // The pad also changes when it is told of another meeting: the tick that told it writes that draft itself.
    if (options.getStartedAt() === named) tick(true, true)
  }
  const unsubscribe = [meetingNotes.subscribe(onWritten), liveMeetingMarks.subscribe(onWritten)]
  meetingNotes.attach(named)
  const iv = setInterval(() => tick(false), 60_000)
  const early = EARLY_SNAPSHOT_MS.map((after) => setTimeout(() => tick(true), after))
  return () => {
    active = false
    for (const off of unsubscribe) off()
    clearInterval(iv)
    for (const timer of early) clearTimeout(timer)
  }
}
