import { coachFeedAfterPartition, type CoachFeedSnapshot } from '@shared/coach-recall'

const feedListeners = new Set<(feed: CoachFeedSnapshot) => void>()

/** The coach window registers the setter for its feed. Partition reset empties every registration. */
export function registerCoachFeedReset(listener: (feed: CoachFeedSnapshot) => void): () => void {
  feedListeners.add(listener)
  return () => {
    feedListeners.delete(listener)
  }
}

/** Drop every registered coach feed. One listener throwing does not keep the next window's prior. */
export function notifyCoachPartition(): void {
  const feed = coachFeedAfterPartition()
  for (const listener of feedListeners) {
    try {
      listener(feed)
    } catch {
      // a torn-down page must not block the other windows
    }
  }
}

/**
 * Subscribe to the main-process partition change. A missing window, a preload that does not expose
 * the event, or a bridge that throws is a no-op, not a throw.
 */
export function subscribeCoachPartition(onChange: () => void): () => void {
  const host = globalThis as { window?: { toto?: { onMemoryPartitionChanged?: unknown } } }
  const subscribe = host.window?.toto?.onMemoryPartitionChanged
  if (typeof subscribe !== 'function') return () => undefined
  try {
    const stop = (subscribe as (cb: () => void) => unknown)(onChange)
    return typeof stop === 'function' ? (stop as () => void) : () => undefined
  } catch {
    return () => undefined
  }
}
