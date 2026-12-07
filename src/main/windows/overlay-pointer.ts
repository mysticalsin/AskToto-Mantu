/**
 * Pointer behaviour of the overlay around its visible widget (Windows, fractional scale).
 *
 * Drag size latch. moveBy reads the bounds and writes them back on every step. At 125% that round
 * trip can grow the size by about 1 DIP per step. The latch keeps the first finite size of a gesture
 * until release (a resize or the gesture's end) or 400 ms with no step.
 *
 * Air click-through. The widget sits in a transparent margin. On Windows that margin ignores the
 * mouse and forwards moves, so a click reaches the app underneath and the page still sees the
 * pointer return. Hide rest ignores the whole window and does not forward. macOS is unchanged, and
 * an exclusive onboarding stage never passes clicks through.
 */

export interface SizeLike {
  width: number
  height: number
}

export interface MoveSizeLatch {
  /** Live position, with the size held since this gesture's first finite step. */
  hold<B extends SizeLike>(live: B): B
  release(): void
}

/** A gap of this many milliseconds since the last step ends the gesture. */
export const MOVE_SIZE_LATCH_IDLE_MS = 400

function finiteSize(live: SizeLike): boolean {
  return Number.isFinite(live.width) && Number.isFinite(live.height)
}

export function createMoveSizeLatch(now: () => number = Date.now, idleMs = MOVE_SIZE_LATCH_IDLE_MS): MoveSizeLatch {
  let held: { width: number; height: number; at: number } | null = null
  return {
    hold(live) {
      const t = now()
      if (!finiteSize(live)) {
        if (!held) return { ...live }
        held.at = t
        return { ...live, width: held.width, height: held.height }
      }
      if (!held || t - held.at >= idleMs) held = { width: live.width, height: live.height, at: t }
      else held.at = t
      return { ...live, width: held.width, height: held.height }
    },
    release() {
      held = null
    }
  }
}

export interface OverlayMouseIgnore {
  ignore: boolean
  /** Forward mouse moves while ignoring, so the page sees the pointer return to the widget. */
  forward: boolean
}

export function overlayMouseIgnore(input: {
  platform: NodeJS.Platform
  /** Parked Hide rest already ignores the whole window. */
  hideClickThrough: boolean
  /** Latest report: the pointer is over transparent air and no button is held. */
  pointerOverAir: boolean
  onboardingLive: boolean
}): OverlayMouseIgnore {
  if (input.hideClickThrough) return { ignore: true, forward: false }
  if (input.platform === 'win32' && input.pointerOverAir && !input.onboardingLive) {
    return { ignore: true, forward: true }
  }
  return { ignore: false, forward: false }
}

/**
 * A reload or a crashed renderer never sends the air cleanup. The new page starts believing it
 * already reported "not air", so it will not send false again. Clear the stale report first, then
 * re-apply: a failed re-apply must not leave the window ignoring clicks over the widget.
 */
export function resetOverlayAir(clear: () => void, apply: () => void): void {
  clear()
  apply()
}
