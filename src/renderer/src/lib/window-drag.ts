import { useEffect, useRef } from 'react'
import { createWindowDragController, type WindowDragController } from './window-drag-controller'

/**
 * Drag the whole overlay window from its empty surface. macOS -webkit-app-region drag only catches the
 * few empty pixels between controls, so we widen it in JS: a pointer-down on non-interactive surface arms
 * a drag, moving past an 8px dead-zone moves the window via the main process's moveBy(); a real drag
 * swallows its trailing click so it doesn't fire whatever it ended on.
 *
 * Interactive controls (anything `.no-drag` — every button/link/slider — plus text fields) never arm a
 * drag by default: they exist to be clicked/typed in, and a click that drifts a few px must stay a
 * click. That is exactly the no-drag hint native app-region already encodes; the JS layer honours it.
 *
 * `armOnControls` inverts that for surfaces that are nearly ALL controls: the collapsed control pill is
 * a row of buttons with only slivers of padding between them, so excluding buttons left it effectively
 * undraggable. There the drag arms everywhere (text fields still excluded) with the same 8px dead zone, so
 * a drifting click on a button still lands as a click — only a deliberate pull moves the window.
 *
 * The click-versus-drag decision lives in window-drag-controller.ts (pure, unit-tested): pointer capture once
 * the drag starts, the crossing move carries the full delta so the grab point stays under the pointer,
 * frame-coalesced moves with a trailing flush, and cancel handling.
 *
 * Shared by the main widget (Bar) and the collapsed control pill (ControlPill). Pass onDragStart to
 * react to the first move (e.g. blur the text input so the caret drops while dragging).
 *
 * `noTouch` skips arming a drag for touch pointers entirely — used by the single root-level instance
 * (hoisted over the whole app, including scrollable panels) so a touchscreen drag-to-scroll gesture on
 * Windows keeps scrolling instead of moving the window. Mouse and pen are unaffected.
 */
/** Next-frame scheduler for the drag flush: rAF, with an 8ms (125 Hz) timer as the race partner because a
 *  blurred, always-on-top overlay can have its requestAnimationFrame throttled while timers still fire. */
const FLUSH_FALLBACK_MS = 8
function scheduleDragFlush(run: () => void): () => void {
  let done = false
  const fire = (): void => {
    if (done) return
    done = true
    cancelAnimationFrame(raf)
    clearTimeout(timer)
    run()
  }
  const raf = requestAnimationFrame(fire)
  const timer = setTimeout(fire, FLUSH_FALLBACK_MS)
  return () => {
    done = true
    cancelAnimationFrame(raf)
    clearTimeout(timer)
  }
}

export function useWindowDrag(
  onDragStart?: () => void,
  opts?: { armOnControls?: boolean; deadZonePx?: number; noTouch?: boolean }
): {
  onPointerDown: (e: React.PointerEvent) => void
  onClickCapture: (e: React.MouseEvent) => void
} {
  const armOnControls = opts?.armOnControls ?? false
  const deadZonePx = opts?.deadZonePx ?? 8
  const noTouch = opts?.noTouch ?? false
  // Mirror the latest onDragStart into a ref so the effect below never needs it in its dep array. Callers
  // that pass a fresh inline callback every render (easy to do by accident) would otherwise tear down and
  // re-add the window listeners on every one of those renders; reading through a ref keeps them mounted once
  // for the component's lifetime while still always invoking the latest callback.
  const onDragStartRef = useRef(onDragStart)
  onDragStartRef.current = onDragStart
  // Same ref treatment for the dead-zone: the listeners mount once, so they read the current value through a ref.
  const deadZoneRef = useRef(deadZonePx)
  deadZoneRef.current = deadZonePx
  // The element the press landed on: it takes pointer capture once the drag starts (never earlier, so a plain
  // click keeps its normal target).
  const captureRef = useRef<Element | null>(null)
  const controllerRef = useRef<WindowDragController | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = createWindowDragController({
      deadZonePx: () => deadZoneRef.current,
      send: (dx, dy) => void window.toto.windowMoveBy(dx, dy),
      onEnd: () => void window.toto.windowMoveBy(0, 0, true),
      schedule: scheduleDragFlush,
      onStart: () => onDragStartRef.current?.(),
      capture: (pointerId) => {
        try {
          captureRef.current?.setPointerCapture(pointerId)
        } catch {
          /* the pointer is already gone */
        }
      }
    })
  }
  const controller = controllerRef.current

  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      if (controller.move({ x: e.screenX, y: e.screenY, buttons: e.buttons, pointerId: e.pointerId })) {
        e.preventDefault()
      }
    }
    const onUp = (): void => controller.release()
    const onCancel = (): void => controller.cancel()
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('lostpointercapture', onCancel)
    window.addEventListener('blur', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('lostpointercapture', onCancel)
      window.removeEventListener('blur', onCancel)
      controller.dispose()
    }
  }, [controller])

  return {
    onPointerDown: (e) => {
      // Start of a new gesture: press() clears any stale drag flag; arming below is conditional.
      controller.reset()
      // Touch pointers never arm a drag here when noTouch is set — a touchscreen's scroll gesture must
      // stay a scroll, not get hijacked into moving the window.
      if (noTouch && e.pointerType === 'touch') return
      // Default: only arm a window-drag from the surface's own EMPTY space — never from an interactive
      // control or a text field. Every clickable in the widget/pill is marked `.no-drag`; honour that hint
      // here the same way native -webkit-app-region does. Arming on buttons meant a click that drifted only
      // a few px (routine on a trackpad) crossed the dead-zone, so onClickCapture silently ate it and the
      // button "wouldn't click". A control exists to be clicked or typed in: a slightly-imperfect click
      // stays a click. Button-dense surfaces (the control pill) opt into armOnControls instead — they have
      // no meaningful empty space, so buttons must arm the drag and the caller raises deadZonePx to keep
      // drifting clicks landing as clicks. Text fields never arm either way (drag-select must work).
      // `.drag` (e.g. Settings' own header) already moves the window natively via -webkit-app-region —
      // this window is frameless+transparent so that CSS property genuinely drives an OS-level drag.
      // Since the app-level instance now wraps that header too, excluding `.drag` here stops the two
      // mechanisms from BOTH firing on the same gesture and doubling every moveBy delta.
      // `a` (any link) is excluded in BOTH modes: an anchor is inherently a control you click to
      // navigate, never a drag handle, so grabbing one must never arm a window drag. This is the root
      // guard for the whole class of "link swallowed by a drifted click" bug — it makes every link
      // safe by default, even ones that forgot the explicit `no-drag` hint, present and future.
      const exclude = armOnControls
        ? 'a, input, textarea, [contenteditable=""], [contenteditable="true"]'
        : 'a, .no-drag, .drag, input, textarea, [contenteditable=""], [contenteditable="true"]'
      if ((e.target as HTMLElement).closest(exclude)) {
        return
      }
      if (e.button === 0) {
        captureRef.current = e.currentTarget as Element
        // On the tiny 41px orb (`armOnControls`), acquire pointer capture immediately on pointerdown so a
        // fast flick never leaves the 51x51 window before crossing the 8px dead zone. The button itself is
        // `e.currentTarget`, so normal clicks still fire `onClick` cleanly on release.
        if (armOnControls) {
          try {
            captureRef.current.setPointerCapture(e.pointerId)
          } catch {
            /* synthetic event or pointer already gone */
          }
        }
        controller.press({ x: e.screenX, y: e.screenY, pointerId: e.pointerId })
      }
    },
    onClickCapture: (e) => {
      // The click that ends a real drag is swallowed. A keyboard activation (detail 0) is never a drag's click.
      if (e.detail !== 0 && controller.consumeClick()) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
  }
}
