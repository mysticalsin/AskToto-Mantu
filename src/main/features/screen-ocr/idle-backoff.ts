/** A weak PC looks less often while the screen stays the same. A window change still reads at once. */
import { MAX_IDLE_INTERVAL_MS } from '../../../shared/device-budget'

export function idleWaitMs(baseMs: number, unchangedPasses: number): number {
  return Math.max(baseMs, Math.min(MAX_IDLE_INTERVAL_MS, baseMs * 2 ** Math.min(unchangedPasses, 6)))
}

/**
 * How long past its last look a description stays held. Once the wait has stretched, a change on the same
 * window can go unseen for up to a minute, so an ask must not be answered from text older than the base wait.
 */
export function backoffHoldMs(holdMs: number, baseMs: number, unchangedPasses: number, ttlMs: number): number {
  return unchangedPasses < 2 ? holdMs : Math.max(0, Math.min(holdMs, baseMs - ttlMs))
}
