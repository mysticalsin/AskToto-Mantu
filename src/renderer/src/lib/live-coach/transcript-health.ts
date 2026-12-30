import type { TranscriptHealth } from '@shared/live-coach/types'
import { FULL_MSG } from '../listen-admitted-queue'
import { NOT_A_PROBLEM } from '../listen-stop-drain'

/** Listening with no audio channel open for this long means the transcript is not coming. */
const NO_CAPTURE_MS = 10_000
/** Audio is open but the recognizer has neither loaded nor started loading after this long. */
const RECOGNIZER_GRACE_MS = 15_000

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
  // A note about how Listen is running still brings words; with a full queue new speech is lost.
  const broken = i.error !== null && (i.error === FULL_MSG || !NOT_A_PROBLEM.has(i.error))
  if (broken || i.recognizerFailed) return 'unavailable'
  return i.listening && !i.capturing && !i.paused && i.listeningForMs > NO_CAPTURE_MS ? 'unavailable' : 'ok'
}

/** The speech recognizer is neither ready nor loading although audio has been open past the grace period. */
export function recognizerFailed(i: { capturing: boolean; live: boolean; listeningForMs: number }): boolean {
  return i.capturing && !i.live && i.listeningForMs > RECOGNIZER_GRACE_MS
}
