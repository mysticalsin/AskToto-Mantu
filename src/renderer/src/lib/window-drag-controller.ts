/**
 * The pure state machine behind useWindowDrag: idle -> armed (pressed, inside the dead zone) -> dragging.
 * It owns the one click-versus-drag decision (`dragged`): a press that crossed the dead zone is a drag, so its
 * trailing click is swallowed and never expands or activates anything; a press that did not is a click.
 *
 * - The drag starts only after the dead zone, and the crossing move carries the full accumulated delta from the
 *   press point, so the grab point stays exactly under the pointer for the whole drag (no trailing offset).
 * - Moves are summed and flushed once per scheduled frame, plus a trailing flush, so a pointer that pauses
 *   still lands its last delta; pointerup flushes at once.
 * - A move with the primary button up (a missed pointerup) ends the drag; cancel (pointercancel, lost
 *   capture, window blur) ends it and clears the swallow flag because no click follows a cancel.
 */
type WindowDragState = 'idle' | 'armed' | 'dragging'

export interface WindowDragDeps {
  deadZonePx: () => number
  send: (dx: number, dy: number) => void
  /** Run `run` on the next frame; returns a canceller. */
  schedule: (run: () => void) => () => void
  onStart?: () => void
  /** Once, after the final flush, and only if a drag actually moved (a click sends nothing). */
  onEnd?: () => void
  /** Called once when the drag starts, so pointer events keep arriving if the pointer leaves the window. */
  capture?: (pointerId: number) => void
}

export interface WindowDragController {
  press: (p: { x: number; y: number; pointerId: number }) => void
  /** Returns true when the move belongs to a drag (the caller prevents its default). */
  move: (p: { x: number; y: number; buttons: number; pointerId: number }) => boolean
  release: () => void
  cancel: () => void
  /** Start of any pointerdown, armed or not: ends a stuck gesture and clears a stale drag flag. */
  reset: () => void
  /** True once for the click that ends a drag. */
  consumeClick: () => boolean
  dispose: () => void
}

export function createWindowDragController(deps: WindowDragDeps): WindowDragController {
  let state: WindowDragState = 'idle'
  let origin = { x: 0, y: 0 }
  let last = { x: 0, y: 0 }
  let pendingDx = 0
  let pendingDy = 0
  let didDrag = false
  let cancelScheduled: (() => void) | null = null

  const flush = (): void => {
    cancelScheduled?.()
    cancelScheduled = null
    if (pendingDx === 0 && pendingDy === 0) return
    const dx = pendingDx
    const dy = pendingDy
    pendingDx = 0
    pendingDy = 0
    deps.send(dx, dy)
  }
  const scheduleFlush = (): void => {
    if (cancelScheduled) return
    cancelScheduled = deps.schedule(() => {
      cancelScheduled = null
      flush()
    })
  }
  const end = (): void => {
    flush() // land any still-buffered delta so the last few px of a drag are never dropped
    const wasDragging = state === 'dragging'
    state = 'idle'
    if (wasDragging) deps.onEnd?.() // follows the last move: same pipe, same order
  }

  return {
    press: (p) => {
      // A new gesture clears any stale flag here, deterministically (never via rAF: a blurred overlay throttles it).
      didDrag = false
      pendingDx = 0
      pendingDy = 0
      cancelScheduled?.()
      cancelScheduled = null
      origin = { x: p.x, y: p.y }
      state = 'armed'
    },
    move: (p) => {
      if (state === 'idle') return false
      if ((p.buttons & 1) === 0) {
        end()
        return false
      }
      if (state === 'armed') {
        if (Math.abs(p.x - origin.x) + Math.abs(p.y - origin.y) < deps.deadZonePx()) return false
        state = 'dragging'
        didDrag = true
        deps.onStart?.()
        deps.capture?.(p.pointerId)
        pendingDx = p.x - origin.x
        pendingDy = p.y - origin.y
        last = { x: p.x, y: p.y }
        scheduleFlush()
        return true
      }
      pendingDx += p.x - last.x
      pendingDy += p.y - last.y
      last = { x: p.x, y: p.y }
      scheduleFlush()
      return true
    },
    release: () => {
      if (state !== 'idle') end()
    },
    cancel: () => {
      if (state === 'idle') return // lostpointercapture after a normal pointerup must keep the click swallow
      end()
      didDrag = false
    },
    reset: () => {
      if (state !== 'idle') end()
      didDrag = false
    },
    consumeClick: () => {
      const was = didDrag
      didDrag = false
      return was
    },
    dispose: () => {
      cancelScheduled?.()
      cancelScheduled = null
    }
  }
}
