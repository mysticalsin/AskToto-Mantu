import { speechRouteAfterSwitch, type SpeechRoute } from '@shared/speech-route'

/**
 * The speech route of each meeting still in this process (LS-2, S8). The renderer reports a cloud-to-on-device switch
 * once, keyed by the meeting's `startedAt`; the save path stamps it into the saved meeting's frontmatter. Main memory
 * only, bounded, and content-free: an engine name and a millisecond offset per meeting, never text or a path.
 */
const MAX_MEETINGS = 16
const routes = new Map<number, SpeechRoute>()

/** Remembers the switch for a meeting. The first report wins: a meeting switches at most once and never back. */
export function recordSpeechRouteSwitch(startedAt: number, atMs: number): { route: SpeechRoute; inserted: boolean } {
  const existing = routes.get(startedAt)
  if (existing) return { route: existing, inserted: false }
  const route = speechRouteAfterSwitch(atMs)
  routes.set(startedAt, route)
  while (routes.size > MAX_MEETINGS) {
    const oldest = routes.keys().next().value
    if (oldest === undefined) break
    routes.delete(oldest)
  }
  return { route, inserted: true }
}

/** The route recorded for a meeting, or undefined when it never switched (every ordinary meeting). */
export function speechRouteFor(startedAt: number): SpeechRoute | undefined {
  return routes.get(startedAt)
}

/** Test seam. */
export function resetSpeechRoutes(): void {
  routes.clear()
}
