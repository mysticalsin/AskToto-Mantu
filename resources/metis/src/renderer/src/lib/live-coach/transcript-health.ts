import type { TranscriptHealth } from '@shared/live-coach/types'

/** Listening with no audio channel open for this long means the transcript is not coming. */
const NO_CAPTURE_MS = 10_000

export interface TranscriptHealthInput {
  listening: boolean
  capturing: boolean
  paused: boolean
  error: string | null
  recognizerFailed: boolean
  listeningForMs: number
}

/** Whether the transcript can be trusted right now. Silence alone is fine: only a broken listener is not. */
export function transcriptHealth(i: TranscriptHealthInput): TranscriptHealth {
  if (i.error !== null || i.recognizerFailed) return 'unavailable'
  return i.listening && !i.capturing && !i.paused && i.listeningForMs > NO_CAPTURE_MS ? 'unavailable' : 'ok'
}
