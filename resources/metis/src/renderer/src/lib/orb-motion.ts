/**
 * Motion policy shared by every orb (Circle thinking-orb, Jarvis particles, Settings picker previews).
 *
 * Orbs are the product's liveness signal, not decorative chrome: they animate by default in every state.
 * They pause only when the document is hidden, the canvas is off screen, or a Settings picker card is not
 * the selected one. Window focus and input idleness are not inputs here; they only change the cadence
 * (`orbFrameBudget` in decorative-frame-loop.ts).
 *
 * OS reduced motion slows the orb clock instead of freezing it: same path, gentler pace.
 */

/** Clock multiplier under OS reduced motion. Above 0: the orb keeps moving. */
export const ORB_REDUCED_MOTION_SCALE = 0.35

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

type MatchMediaFn = typeof globalThis.matchMedia | undefined

const defaultMatchMedia = (): MatchMediaFn =>
  typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia.bind(globalThis) : undefined

export function orbMotionScale(reducedMotion: boolean): number {
  return reducedMotion ? ORB_REDUCED_MOTION_SCALE : 1
}

/** Orb clock in seconds for a `performance.now()` reading. Time based, so cadence never changes the path. */
export function orbClockSeconds(nowMs: number, rate: number, reducedMotion: boolean): number {
  return (nowMs / 1000) * rate * orbMotionScale(reducedMotion)
}

/** Whether an orb may run its frame loop. */
export function orbLoopRuns(input: { animate: boolean; hidden: boolean; onScreen: boolean }): boolean {
  return input.animate && !input.hidden && input.onScreen
}

/** True only when the OS reports reduced motion. Missing or failing matchMedia reads as false. */
export function prefersReducedMotion(mm: MatchMediaFn = defaultMatchMedia()): boolean {
  if (typeof mm !== 'function') return false
  try {
    return mm(REDUCED_MOTION_QUERY).matches === true
  } catch {
    return false
  }
}

type LegacyMediaQueryList = {
  addListener?: (listener: (event: { matches: boolean }) => void) => void
  removeListener?: (listener: (event: { matches: boolean }) => void) => void
}

/** Follow live OS reduced-motion changes. Returns a disposer; a no-op where matchMedia is missing. */
export function subscribeReducedMotion(
  listener: (reduced: boolean) => void,
  mm: MatchMediaFn = defaultMatchMedia()
): () => void {
  if (typeof mm !== 'function') return () => undefined
  let mql: MediaQueryList
  try {
    mql = mm(REDUCED_MOTION_QUERY)
  } catch {
    return () => undefined
  }
  const onChange = (event: { matches: boolean }): void => listener(event.matches === true)
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }
  const legacy = mql as unknown as LegacyMediaQueryList
  legacy.addListener?.(onChange)
  return () => legacy.removeListener?.(onChange)
}
