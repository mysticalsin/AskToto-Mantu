/** A weak PC looks less often while the screen stays the same. A window change still reads at once. */
import { MAX_IDLE_INTERVAL_MS } from '../../../shared/device-budget'
import type { ReadCadenceDecision } from './read-cadence'

export function idleWaitMs(baseMs: number, unchangedPasses: number): number {
  return Math.max(baseMs, Math.min(MAX_IDLE_INTERVAL_MS, baseMs * 2 ** Math.min(unchangedPasses, 6)))
}

/**
 * How long past its last look a description stays held. The wait stretches from the first unchanged look, and a
 * change on the same window can go unseen for that long, so an ask is never answered from text older than the
 * base wait. A machine that does not back off passes Infinity and keeps the whole hold.
 */
export function backoffHoldMs(holdMs: number, baseMs: number, ttlMs: number): number {
  return Math.max(0, Math.min(holdMs, baseMs - ttlMs))
}

/** True when this tick may look. A PC that stays busy still gets one look a minute, or it would never read. */
export function createBusyFloor(now: () => number): (decision: ReadCadenceDecision) => boolean {
  let busySince: number | null = null
  return (decision) => {
    if (!decision.paused || decision.reason !== 'cpu') {
      busySince = null
      return !decision.paused
    }
    const at = now()
    busySince ??= at
    if (at - busySince < MAX_IDLE_INTERVAL_MS) return false
    busySince = at
    return true
  }
}
