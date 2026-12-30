import { onRecordingEnded, recordingMeetingStart } from './features/live-coach/recording-session'

/** A decode ended on purpose: the meeting ended, somebody objected, or the model was removed. */
export class ParakeetCancelledError extends Error {
  constructor() {
    super('Parakeet processing was cancelled.')
    this.name = 'ParakeetCancelledError'
  }
}

/** The last meeting whose recording ended. Main's recording goes off at Stop, while the last words are still fed. */
let lastEnded: number | null = null
onRecordingEnded((meeting) => {
  if (meeting !== null) lastEnded = meeting
})

/**
 * For a speech feed: such a decode is answered with no words when nobody waits for them: its meeting has ended, or
 * the window is empty (it only loads the model). Anybody still waiting for words (a meeting that goes on, a
 * dictation) gets the failure and tries again.
 */
export function wordsUnlessCancelled(
  decode: Promise<string>,
  window: { samples?: unknown; startedAt?: unknown }
): Promise<string> {
  return decode.catch((error: unknown) => {
    const { samples, startedAt } = window
    const over = startedAt === lastEnded && startedAt !== recordingMeetingStart()
    if (
      (over || (samples as Float32Array).length === 0) &&
      error instanceof Error &&
      error.name === 'ParakeetCancelledError'
    )
      return ''
    throw error
  })
}
