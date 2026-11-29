import type { TabId } from './settings-tabs'

/**
 * Settings stays mounted, so the person can leave the tab a caller asked for.
 * A later open of that same tab has to count again. The request number is what
 * makes the repeat visible. An open with no tab leaves them where they are.
 * A changed tab name still follows, even when the number did not move.
 */
export function settingsTabAfterRequest(input: {
  current: TabId
  requested: TabId | null
  request: number
  seen: number
}): { tab: TabId; seen: number; clearSearch: boolean } {
  if (input.request !== input.seen) {
    return {
      tab: input.requested ?? input.current,
      seen: input.request,
      clearSearch: input.requested != null
    }
  }
  if (input.requested && input.requested !== input.current) {
    return { tab: input.requested, seen: input.seen, clearSearch: true }
  }
  return { tab: input.current, seen: input.seen, clearSearch: false }
}
