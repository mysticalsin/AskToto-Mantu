/**
 * The custom dictionary, loaded before a dictation starts. `terms()` never reads.
 * A read that is still going after DICTIONARY_READ_MS stops blocking the caller;
 * a late success still fills the cache for the next turn.
 */

export const DICTIONARY_READ_MS = 1_500

export interface DictationTermCache<T> {
  warm(): Promise<readonly T[]>
  terms(): readonly T[]
}

export function createDictationTermCache<T>(
  load: () => Promise<readonly T[]>,
  subscribe?: (listener: () => void) => () => void
): DictationTermCache<T> {
  let terms: readonly T[] = []
  let flight: Promise<readonly T[]> | null = null
  let generation = 0
  let again = false

  const warm = (): Promise<readonly T[]> => {
    if (flight) return flight
    const ticket = ++generation
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = new Promise<readonly T[]>((resolve) => {
      let settled = false
      const finish = (list: readonly T[]): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(list)
      }
      timer = setTimeout(() => finish(terms), DICTIONARY_READ_MS)
      timer.unref?.()
      let pending: Promise<readonly T[]>
      try {
        pending = Promise.resolve(load())
      } catch {
        finish(terms)
        return
      }
      void pending.then(
        (list) => {
          if (ticket !== generation) return
          if (!again) terms = list
          finish(terms)
        },
        () => finish(terms)
      )
    })
    flight = run
    void run.finally(() => {
      if (flight === run) flight = null
      if (!again) return
      again = false
      void warm()
    })
    return run
  }

  subscribe?.(() => {
    if (flight) {
      again = true
      return
    }
    void warm()
  })

  return { warm, terms: () => terms }
}
