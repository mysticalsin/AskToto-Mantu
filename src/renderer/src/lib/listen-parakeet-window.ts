/**
 * Per-window Parakeet feed. A failing or slow window is retried, and if it still fails only that window is
 * lost: one bad decode never switches the whole session to the weaker Whisper path.
 */

export const PARAKEET_WINDOW_RETRIES = 1

/** Shown once a run of windows has failed even after retrying; retracted by the next window that decodes. */
export const PARAKEET_STALLED_MSG = 'Speech recognition is struggling. Some audio could not be transcribed.'

export type ParakeetWindowOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown }

let warming: Promise<void> | null = null

/** Windows wait for this load instead of spending their decode budget on a cold model. */
export function holdFeedsUntil(load: Promise<unknown>): void {
  const settled: Promise<void> = load.then(
    () => {},
    () => {}
  )
  warming = settled
  void settled.then(() => {
    if (warming === settled) warming = null
  })
}

export function parakeetWarming(): boolean {
  return warming !== null
}

export async function feedParakeetWindow<T>(
  feed: () => Promise<T>,
  timeoutMs: number,
  retries: number = PARAKEET_WINDOW_RETRIES
): Promise<ParakeetWindowOutcome<T>> {
  while (warming) await warming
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
 * Whether a window held anything to recognise. A window that is silent, or was emptied by echo cancellation, lost no
 * speech when its decode failed, so it never counts toward "Speech recognition is struggling".
 */
export function windowHadSpeech(samples: Float32Array): boolean {
  if (samples.length === 0) return false
  let sum = 0
  for (const v of samples) sum += v * v
  return Math.sqrt(sum / samples.length) >= SPEECH_RMS_FLOOR
}
