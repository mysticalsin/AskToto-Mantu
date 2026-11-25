/**
 * Canvas backing store for the thinking-orb canvases (Bar Circle, Settings Circle card, first frame).
 *
 * One rule for every paint path, so the first frame and the live loop never disagree: the display's device
 * pixel ratio, capped at 2x, raised to the caller's floor. The Bar Circle floors at 2x (BAR_PILL_BACKING_DPR)
 * because its 64 avatar is shown scaled to 41; a 1x bitmap there reads soft. Before this, the live loop reset
 * the Circle to 1x on a 1x display right after the 2x first frame.
 */

export const ORB_MAX_BACKING_DPR = 2

export function orbBackingDpr(reported: number | undefined, minDpr = 1): number {
  const display =
    typeof reported === 'number' && Number.isFinite(reported) && reported > 0
      ? Math.min(ORB_MAX_BACKING_DPR, reported)
      : 1
  return Math.max(minDpr, display)
}

export function currentDevicePixelRatio(): number {
  return typeof devicePixelRatio === 'number' ? devicePixelRatio : 1
}

/** Size the backing store for `size` CSS px at `dpr`. True when it changed (which also clears the canvas). */
export function sizeOrbCanvas(canvas: { width: number; height: number }, size: number, dpr: number): boolean {
  const px = Math.round(size * dpr)
  if (canvas.width === px && canvas.height === px) return false
  canvas.width = px
  canvas.height = px
  return true
}

type MatchMediaFn = typeof globalThis.matchMedia | undefined

export interface DevicePixelRatioEnv {
  matchMedia: MatchMediaFn
  devicePixelRatio: () => number
}

const browserEnv = (): DevicePixelRatioEnv => ({
  matchMedia: typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia.bind(globalThis) : undefined,
  devicePixelRatio: currentDevicePixelRatio
})

/**
 * Report device pixel ratio changes (the window moved to a display with another scale, or the scale changed).
 * Watches `(resolution: <current>dppx)` and re-arms on the new ratio after each change. Returns a disposer.
 */
export function subscribeDevicePixelRatio(
  listener: (dpr: number) => void,
  env: DevicePixelRatioEnv = browserEnv()
): () => void {
  const mm = env.matchMedia
  if (typeof mm !== 'function') return () => undefined
  let disarm: () => void = () => undefined
  let disposed = false
  const arm = (): void => {
    let mql: MediaQueryList
    try {
      mql = mm(`(resolution: ${env.devicePixelRatio()}dppx)`)
    } catch {
      return
    }
    const onChange = (): void => {
      disarm()
      if (disposed) return
      listener(env.devicePixelRatio())
      arm()
    }
    mql.addEventListener('change', onChange)
    disarm = () => {
      mql.removeEventListener('change', onChange)
      disarm = () => undefined
    }
  }
  arm()
  return () => {
    disposed = true
    disarm()
  }
}
