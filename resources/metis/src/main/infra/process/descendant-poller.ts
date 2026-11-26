/**
 * One shared descendant poll for every live custom-MCP stdio server. A server lives only for the wire request that
 * spawned it (list or call), so "no server" is "idle": no timer exists then. While servers live there is one process
 * listing per tick, shared by all of them, never two at once (the next tick is only scheduled after the listing and the
 * identity reads finish), and the interval backs off with the age of the youngest live server: fast while a
 * descendant is most likely to appear, slow during a long call.
 */
import type { ProcessLink } from './descendant-tracker'

export const POLL_FAST_MS = 1000
export const POLL_MEDIUM_MS = 2000
export const POLL_SLOW_MS = 5000
export const POLL_FAST_WINDOW_MS = 15_000
export const POLL_MEDIUM_WINDOW_MS = 60_000

export function intervalForAge(ageMs: number): number {
  if (ageMs < POLL_FAST_WINDOW_MS) return POLL_FAST_MS
  return ageMs < POLL_MEDIUM_WINDOW_MS ? POLL_MEDIUM_MS : POLL_SLOW_MS
}

export interface PolledTracker {
  readonly poll: (links: readonly ProcessLink[]) => Promise<void>
}

export interface DescendantPoller {
  /** Starts watching a live server. Returns what ends the watching (the last one cancels the timer). */
  readonly add: (tracker: PolledTracker) => () => void
}

export function createDescendantPoller(deps: {
  listLinks: () => Promise<ProcessLink[]>
  schedule: (run: () => void, ms: number) => () => void
  now?: () => number
}): DescendantPoller {
  const now = deps.now ?? Date.now
  const live = new Map<PolledTracker, number>()
  let cancel: (() => void) | null = null
  let running = false

  const next = (): void => {
    if (live.size === 0 || cancel) return
    const youngest = Math.min(...[...live.values()].map((startedAt) => now() - startedAt))
    cancel = deps.schedule(() => void tick(), intervalForAge(youngest))
  }

  const tick = async (): Promise<void> => {
    cancel = null
    if (running || live.size === 0) return
    running = true
    try {
      const links = await deps.listLinks().catch(() => [] as ProcessLink[])
      for (const tracker of [...live.keys()]) await tracker.poll(links)
    } finally {
      running = false
      next()
    }
  }

  return {
    add(tracker) {
      live.set(tracker, now())
      if (!cancel && !running) cancel = deps.schedule(() => void tick(), 0)
      return () => {
        live.delete(tracker)
        if (live.size === 0) {
          cancel?.()
          cancel = null
        }
      }
    }
  }
}
