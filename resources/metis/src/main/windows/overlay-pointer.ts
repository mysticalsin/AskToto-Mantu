/**
 * Pointer behaviour of the overlay window around its visible widget (owner report 2026-11-18, Windows 125 %).
 *
 * 1. Drag size latch. A drag moves the window in many small steps (`moveBy`). Each step read `getBounds()` and wrote
 *    it back moved; at a fractional display scale every DIP -> pixel -> DIP round trip can round the size up, so the
 *    window grew about 1 DIP per step (measured: 880x192 -> 940x248 after 60 steps). The latch keeps the size from the
 *    first step of a gesture for every later step; an explicit resize, the gesture's end or a pause releases it.
 *
 * 2. Air click-through. The widget sits inside a transparent margin (stealth glow padding, the hug window's slack).
 *    Clicks there hit Métis instead of the app underneath and started window drags. On Windows the renderer reports
 *    when the pointer is over that air, and main makes the window ignore the mouse there, forwarding moves so the
 *    renderer still sees the pointer return to the widget. macOS is unchanged.
 */

export interface SizeLike {
  width: number
  height: number
}

export interface MoveSizeLatch {
  /** The bounds to move from: the live position with the size held since the gesture's first step. */
  hold<B extends SizeLike>(live: B): B
  release(): void
}

/** Steps of one drag arrive every frame; a gap longer than this starts a new gesture. */
export const MOVE_SIZE_LATCH_IDLE_MS = 400

export function createMoveSizeLatch(now: () => number = Date.now, idleMs = MOVE_SIZE_LATCH_IDLE_MS): MoveSizeLatch {
  let held: (SizeLike & { at: number }) | null = null
  return {
    hold(live) {
      const t = now()
      if (!held || t - held.at > idleMs) held = { width: live.width, height: live.height, at: t }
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
  /** Forward mouse moves while ignoring, so the renderer can tell when the pointer is back over the widget. */
  forward: boolean
}

export function overlayMouseIgnore(input: {
  platform: NodeJS.Platform
  /** The parked Hide rest's existing whole-window click-through. */
  hideClickThrough: boolean
  /** The renderer's latest report: the pointer is over transparent air, no button held. */
  pointerOverAir: boolean
  onboardingLive: boolean
}): OverlayMouseIgnore {
  if (input.hideClickThrough) return { ignore: true, forward: false }
  if (input.platform === 'win32' && input.pointerOverAir && !input.onboardingLive) return { ignore: true, forward: true }
  return { ignore: false, forward: false }
}
