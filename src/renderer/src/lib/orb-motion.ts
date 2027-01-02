/**
 * Motion policy shared by every orb (Circle thinking-orb, Jarvis particles, Settings picker previews).
 *
 * Orbs are the product's liveness signal, not decorative chrome: they animate by default in every state.
 * They pause only when the overlay is hidden, the canvas is off screen, or a Settings picker card is not
 * the selected one. Window focus and input idleness are not inputs here; they only change the cadence
 * (`orbFrameBudget` in decorative-frame-loop.ts).
 *
 * "Hidden" is the document's own state or main's overlay signal (window.toto.overlayVisibility). The overlay
 * runs with backgroundThrottling off, so its document never reports hidden; main's signal covers hide,
 * minimize and the tray Show/Hide.
 *
 * OS reduced motion stops the mounted Bar orbs (`shouldAnimateOrb`): one still frame, no clock.
 * `ORB_REDUCED_MOTION_SCALE` stays for a caller that opts into a slower clock. It is above 0.
 */

/** Opt-in slower clock. Above 0: a caller that uses it keeps moving. Bar orbs do not. */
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

/**
 * The resting Circle paints 6 to 15 times a second. At full speed a slice twist then lands in one or two jumps,
 * so its clock runs slower. The first frame and the live loop use the same rate.
 */
export const restingOrbRate = (rate: number, resting: boolean): number => (resting ? rate * 0.3 : rate)

/**
 * The Circle's live clock. It starts on the same pose as the first frame (`orbClockSeconds` at mount), then
 * accumulates: a live reduced-motion toggle changes only the rate from that instant and carries the phase over,
 * so the motion never jumps.
 */
export function createOrbClock(
  rate: number,
  reducedMotion: boolean,
  nowMs: number
): { seconds(nowMs: number): number; setReduced(reducedMotion: boolean, nowMs: number): void } {
  let reduced = reducedMotion
  let anchorMs = nowMs
  let anchorSeconds = orbClockSeconds(nowMs, rate, reduced)
  const seconds = (at: number): number => anchorSeconds + ((at - anchorMs) / 1000) * rate * orbMotionScale(reduced)
  return {
    seconds,
    setReduced(next, at) {
      if (next === reduced) return
      anchorSeconds = seconds(at)
      anchorMs = at
      reduced = next
    }
  }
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

/** The preload bridge main's overlay signal arrives on (src/preload/overlay-visibility.ts). */
export interface OverlayVisibilityBridge {
  onChange(cb: (visible: boolean) => void): () => void
}

let overlayHiddenNow = false
const overlayHiddenListeners = new Set<(hidden: boolean) => void>()
let bridgeConnected = false

const defaultOverlayBridge = (): OverlayVisibilityBridge | undefined =>
  (globalThis as { toto?: { overlayVisibility?: OverlayVisibilityBridge } }).toto?.overlayVisibility

/** True while main reports the overlay window hidden or minimized. */
export function overlayHidden(): boolean {
  return overlayHiddenNow
}

/** Record main's overlay signal and tell every orb loop. Exported for tests. */
export function setOverlayHidden(hidden: boolean): void {
  if (hidden === overlayHiddenNow) return
  overlayHiddenNow = hidden
  for (const listener of [...overlayHiddenListeners]) listener(hidden)
}

/**
 * Follow the overlay-hidden signal. The first subscriber connects the preload bridge once for the renderer's
 * lifetime; a window without the bridge never reports hidden.
 */
export function subscribeOverlayHidden(
  listener: (hidden: boolean) => void,
  bridge: OverlayVisibilityBridge | undefined = defaultOverlayBridge()
): () => void {
  if (!bridgeConnected && bridge && typeof bridge.onChange === 'function') {
    bridgeConnected = true
    bridge.onChange((visible) => setOverlayHidden(!visible))
  }
  overlayHiddenListeners.add(listener)
  return () => {
    overlayHiddenListeners.delete(listener)
  }
}

/**
 * One start/stop decision for an orb loop, shared by the Circle and Jarvis: run while animated, on screen and
 * neither the document nor the overlay window is hidden. `sync` re-evaluates; the overlay signal calls it itself.
 */
export function createOrbLoopController(
  loop: { start(): void; stop(): void },
  input: { animate: boolean; documentHidden: () => boolean; onScreen: () => boolean },
  bridge?: OverlayVisibilityBridge
): { sync(): void; dispose(): void } {
  let disposed = false
  const sync = (): void => {
    if (disposed) return
    const hidden = input.documentHidden() || overlayHidden()
    if (orbLoopRuns({ animate: input.animate, hidden, onScreen: input.onScreen() })) loop.start()
    else loop.stop()
  }
  const unsubscribe = subscribeOverlayHidden(sync, bridge ?? defaultOverlayBridge())
  return {
    sync,
    dispose() {
      disposed = true
      unsubscribe()
    }
  }
}

/**
 * One-off repaints (mount, state change, pixel-ratio change, reduced-motion toggle) that must not paint behind a
 * hidden overlay. While `isHidden()` a request only marks a frame pending; it paints once when the overlay is shown
 * again (main's signal), or on `flush()` once visible (the document's own visibilitychange).
 */
export function createDeferredPaint(
  paint: () => void,
  isHidden: () => boolean,
  bridge?: OverlayVisibilityBridge
): { request(): void; flush(): void; dispose(): void } {
  let pending = false
  let disposed = false
  const flush = (): void => {
    if (disposed || !pending || isHidden()) return
    pending = false
    paint()
  }
  const unsubscribe = subscribeOverlayHidden(flush, bridge ?? defaultOverlayBridge())
  return {
    request() {
      if (disposed) return
      pending = true
      flush()
    },
    flush,
    dispose() {
      disposed = true
      pending = false
      unsubscribe()
    }
  }
}
