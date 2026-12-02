/**
 * Keeps the recognizer's model loaded by the time a dictation ends.
 *
 * The recognizer loads its model lazily, on the first recognition, which costs a second or more. A dictation that is the
 * first use since launch would then pay that wait after the person lets go of the key. `warm()` is called when the key
 * goes down, so the load runs while the person is still speaking. It never downloads anything (a model that is not on
 * disk is left alone), never throws, and is cheap when the model is already loaded: calls inside `recheckMs` of the
 * last confirmed load do nothing.
 */
export interface ModelWarmerDeps {
  /** The model files are on disk and complete. Never starts a download. */
  ready(): Promise<boolean>
  /** Load the model in the recognizer host. */
  warmup(): Promise<void>
  now(): number
  /** How long a confirmed load is trusted before it is asked again. */
  recheckMs?: number
}

export interface ModelWarmer {
  warm(): void
}

export const MODEL_RECHECK_MS = 5 * 60_000

export function createModelWarmer(deps: ModelWarmerDeps): ModelWarmer {
  const recheckMs = deps.recheckMs ?? MODEL_RECHECK_MS
  let running = false
  let confirmedAt: number | null = null
  return {
    warm() {
      if (running) return
      if (confirmedAt !== null && deps.now() - confirmedAt < recheckMs) return
      running = true
      void (async () => {
        try {
          if (!(await deps.ready())) return
          await deps.warmup()
          confirmedAt = deps.now()
        } catch {
          /* a failed warm-up costs only the wait it was meant to hide; the recognition reports its own errors */
        } finally {
          running = false
        }
      })()
    }
  }
}
