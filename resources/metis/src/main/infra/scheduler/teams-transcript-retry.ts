/**
 * Teams finishes a meeting's transcript minutes after the meeting ends, so the speaker-name backfill that runs at
 * save time usually finds nothing yet. These are its later tries, counted from the save; each one runs only while
 * the previous one still found no transcript. The wakeups are unref'd: they never keep the app alive, and a quit
 * simply drops them.
 */
export const TEAMS_TRANSCRIPT_RETRY_MS = [3 * 60_000, 10 * 60_000, 30 * 60_000]

export type TranscriptRetrySchedule = (run: () => void, delayMs: number) => void

const scheduleUnref: TranscriptRetrySchedule = (run, delayMs) => {
  const timer = setTimeout(run, Math.max(0, delayMs))
  timer.unref?.()
}

/** Runs `attempt` at each delay while it reports `pending` (no transcript yet). A throw ends the retries quietly. */
export function retryWhileTranscriptPending(
  attempt: () => Promise<{ pending?: boolean }>,
  delaysMs: readonly number[] = TEAMS_TRANSCRIPT_RETRY_MS,
  schedule: TranscriptRetrySchedule = scheduleUnref
): void {
  const next = (index: number): void => {
    if (index >= delaysMs.length) return
    const waitMs = delaysMs[index] - (index > 0 ? delaysMs[index - 1] : 0)
    schedule(() => {
      attempt().then(
        (result) => {
          if (result.pending) next(index + 1)
        },
        () => {}
      )
    }, waitMs)
  }
  next(0)
}
