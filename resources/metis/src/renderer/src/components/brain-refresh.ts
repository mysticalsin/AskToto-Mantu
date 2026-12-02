import { INTELLIGENCE_STATUS_UNAVAILABLE } from '@shared/intelligence-pass'

/**
 * A contained refresh still returns its outcome to an explicit click. A call made before the read starts
 * shares that read. A call made while it is reading gets exactly one more read, started after this one
 * ends, so no caller is answered by a read that began before it asked.
 */
export function createBrainRefresh<T>(
  read: () => Promise<T>,
  apply: (snapshot: T) => void,
  onFailure: (message: string) => void,
  onSettled: () => void
): () => Promise<{ ok: boolean }> {
  let pending: Promise<{ ok: boolean }> | null = null
  let queued: Promise<{ ok: boolean }> | null = null
  let reading = false
  const start = (): Promise<{ ok: boolean }> => {
    pending = Promise.resolve()
      .then(() => {
        reading = true
        return read()
      })
      .then((snapshot) => {
        apply(snapshot)
        return { ok: true }
      })
      .catch(() => {
        onFailure(INTELLIGENCE_STATUS_UNAVAILABLE)
        return { ok: false }
      })
      .finally(() => {
        pending = null
        reading = false
        onSettled()
      })
    return pending
  }
  const startQueued = (): Promise<{ ok: boolean }> => {
    queued = null
    return start()
  }
  return () => {
    if (queued) return queued
    if (!pending) return start()
    if (!reading) return pending
    queued = pending.then(startQueued, startQueued)
    return queued
  }
}
