/**
 * Run work only after the browser has committed a frame, then one more.
 *
 * The first requestAnimationFrame fires before that frame is painted. The second fires after it,
 * so Shiki/onig chunk loads and ASR model init do not compete with first meaningful paint.
 * This is not an idle deferral and not a multi-second delay: two frames, then the callback.
 * A runtime with no animation frame (the node listen harness) runs inline so boot tests keep
 * their existing turn; the browser path is the two-frame gate.
 */
function defaultRequestFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(() => callback())
  callback()
  return 0
}

export function afterFirstPaint(
  run: () => void,
  requestFrame: (callback: () => void) => number = defaultRequestFrame
): () => void {
  let cancelled = false
  requestFrame(() => {
    if (cancelled) return
    requestFrame(() => {
      if (!cancelled) run()
    })
  })
  return () => {
    cancelled = true
  }
}
