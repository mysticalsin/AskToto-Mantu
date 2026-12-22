/**
 * Groups streamed answer text before it reaches React. Every publish re-renders the app root and re-lexes the
 * answer, so publishing once per token or per frame saturates a weak PC. The first chunk goes out at once; the
 * rest goes out on a short timer. Text is only ever appended and handed over whole, so nothing is lost or
 * reordered, and `flush` gives the exact full text at any moment (done, stop, error, tab hidden).
 */
import { resolveVisualQualityTier, type VisualQualityTier } from './quality-tier'

export function publishIntervalMs(tier: VisualQualityTier = resolveVisualQualityTier()): number {
  return tier === 'low' ? 80 : 33 // about 12 and 30 updates a second
}

export interface TextBatcher {
  /** Adds streamed text. True when it was the first chunk since `reset`, which is published at once. */
  push(text: string): boolean
  flush(): void
  /** Stops the pending timer and keeps the text for the next push or flush. */
  cancel(): void
  /** Drops unpublished text; the next push counts as a first chunk. */
  reset(): void
  /** Publishes when the page is hidden or shown, because hidden pages run timers late. Returns the cleanup. */
  watchVisibility(): () => void
}

export function createTextBatcher(publish: (chunk: string) => void): TextBatcher {
  const interval = publishIntervalMs()
  let pending = ''
  let started = false
  let publishedAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const flush = (): void => {
    cancel()
    if (!pending) return
    const chunk = pending
    pending = ''
    publishedAt = Date.now()
    publish(chunk)
  }
  return {
    push(text) {
      pending += text
      if (!started) {
        started = true
        flush()
        return true
      }
      // Clamped both ways so a wall-clock change can never hold the text back.
      timer ??= setTimeout(flush, Math.min(interval, Math.max(0, publishedAt + interval - Date.now())))
      return false
    },
    flush,
    cancel,
    reset() {
      cancel()
      pending = ''
      started = false
    },
    watchVisibility() {
      if (typeof document === 'undefined' || !document.addEventListener) return () => {}
      document.addEventListener('visibilitychange', flush)
      return () => document.removeEventListener('visibilitychange', flush)
    }
  }
}
