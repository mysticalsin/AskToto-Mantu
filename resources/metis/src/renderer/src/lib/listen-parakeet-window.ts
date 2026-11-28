/**
 * Per-window Parakeet feed. A failing window is retried, then Whisper may decode that window only.
 * The next window tries Parakeet first. One bad window never switches the session engine.
 */

import {
  transcribeParakeetWindowWithFallback,
  type WhisperWindowFn
} from './listen-parakeet-fallback'

export const PARAKEET_WINDOW_RETRIES = 1

/** Shown once a run of windows has failed even after retrying; retracted by the next window that decodes. */
export const PARAKEET_STALLED_MSG = 'Speech recognition is struggling. Some audio could not be transcribed.'

export type ParakeetWindowOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown }

export async function feedParakeetWindow<T>(
  feed: () => Promise<T>,
  timeoutMs: number,
  retries: number = PARAKEET_WINDOW_RETRIES
): Promise<ParakeetWindowOutcome<T>> {
  let error: unknown
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('parakeet feed timed out')), timeoutMs)
      })
      return { ok: true, value: await Promise.race([feed(), timeout]) }
    } catch (e) {
      error = e
    } finally {
      clearTimeout(timer)
    }
  }
  return { ok: false, error }
}

/** The error banner after a window: raise our note at the failure streak, retract only our own note on success. */
export function parakeetStallNote(current: string | null, failures: number, streak = 3): string | null {
  if (failures >= streak) return current ?? PARAKEET_STALLED_MSG
  return failures === 0 && current === PARAKEET_STALLED_MSG ? null : current
}

/** State update helper: the same object back when the note does not change, so a healthy window never re-renders. */
export function withParakeetStallNote<S extends { error: string | null }>(state: S, failures: number): S {
  const error = parakeetStallNote(state.error, failures)
  return error === state.error ? state : { ...state, error }
}

/** The level below which a window carries no speech (the same floor the main process uses before it decodes). */
const SPEECH_RMS_FLOOR = 0.001

/**
 * Retry one Parakeet window, then Whisper for that PCM only. The next call tries Parakeet first again.
 * A missing or failed Whisper decode is an empty failure, not a thrown error and not a session engine change.
 */
export async function feedParakeetWindowWithFallback<T>(
  feed: () => Promise<T>,
  timeoutMs: number,
  pcm: Float32Array,
  whisper: WhisperWindowFn | null
): Promise<ParakeetWindowOutcome<T | { text: string; engine: 'whisper-window-fallback' }>> {
  const out = await transcribeParakeetWindowWithFallback({
    pcm,
    transcribeParakeet: feed,
    transcribeWhisper: whisper,
    timeoutMs
  })
  if (!out.ok) return { ok: false, error: new Error('parakeet window failed') }
  if (out.engine === 'whisper-window-fallback') {
    return { ok: true, value: { text: out.text, engine: 'whisper-window-fallback' } }
  }
  return { ok: true, value: out.value }
}

/**
 * Whether a window held anything to recognise. A window that is silent, or was emptied by echo cancellation, lost no
 * speech when its decode failed, so it never counts toward "Speech recognition is struggling".
 */
export function windowHadSpeech(samples: Float32Array): boolean {
  if (samples.length === 0) return false
  let sum = 0
  for (const v of samples) sum += v * v
  return Math.sqrt(sum / samples.length) >= SPEECH_RMS_FLOOR
}
