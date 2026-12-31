/**
 * display-pointer-follow.ts — live multi-monitor pointer following when `showOnDisplay` is null
 * ("Whichever screen my mouse is on").
 *
 * Keeps a short dwell (250 ms) on the new monitor so briefly crossing a display boundary never
 * causes the bar or parked island to ping-pong, and never yanks an open Settings surface, an
 * actively hovered answer, or an in-progress drag out from under the user.
 */
import type { DisplayLike, DisplayPoint } from '@shared/display-target'
import type { OverlayLayout } from '@shared/overlay-chrome'
import { overlayUsesHover } from '@shared/overlay-chrome'

export const POINTER_DISPLAY_DWELL_MS = 250

export interface PointerDisplayDecisionInput<D extends DisplayLike> {
  now: number
  pinnedDisplay: D | null
  displayCount: number
  windowDisplay: D
  cursorDisplay: D
  layout: OverlayLayout
  islandResting: boolean
  windowVisible: boolean
  settingsSurfaceOpen: boolean
  windowMinimized: boolean
  dragging?: boolean
}

export interface PointerDisplayFollower<D extends DisplayLike> {
  /** Returns the target display once the pointer has dwelled on a different monitor long enough, else null. */
  step(input: PointerDisplayDecisionInput<D>): D | null
  reset(): void
}

/** Pure dwell state machine for moving the overlay onto the pointer's monitor in "Where my pointer is" mode. */
export function createPointerDisplayFollower<D extends DisplayLike>(
  dwellMs: number = POINTER_DISPLAY_DWELL_MS
): PointerDisplayFollower<D> {
  let pendingDisplayId: number | null = null
  let pendingSince = 0

  const reset = (): void => {
    pendingDisplayId = null
    pendingSince = 0
  }

  return {
    reset,
    step(input) {
      if (
        input.pinnedDisplay !== null ||
        input.displayCount <= 1 ||
        input.settingsSurfaceOpen ||
        input.windowMinimized ||
        input.dragging === true
      ) {
        reset()
        return null
      }
      // In hover layouts (hide/island), only follow while parked or hidden so moving the mouse
      // to another monitor to copy text does not yank an open answer out from under the user.
      if (overlayUsesHover(input.layout) && !input.islandResting && input.windowVisible) {
        reset()
        return null
      }
      if (input.cursorDisplay.id === input.windowDisplay.id) {
        reset()
        return null
      }
      if (pendingDisplayId !== input.cursorDisplay.id) {
        pendingDisplayId = input.cursorDisplay.id
        pendingSince = input.now
        return null
      }
      if (input.now - pendingSince < dwellMs) return null
      reset()
      return input.cursorDisplay
    }
  }
}

/** True when cursor polling should stay armed solely to follow the pointer across multiple displays. */
export function shouldWatchForPointerDisplayFollow(input: {
  platform: NodeJS.Platform
  onboardingDone: boolean
  pinnedDisplay: DisplayLike | null
  displayCount: number
}): boolean {
  if (!input.onboardingDone) return false
  if (input.platform !== 'darwin' && input.platform !== 'win32') return false
  return input.pinnedDisplay === null && input.displayCount > 1
}

export function displayUnderPoint<D extends DisplayLike>(
  screen: { getDisplayNearestPoint(point: DisplayPoint): D },
  point: DisplayPoint
): D | null {
  try {
    return screen.getDisplayNearestPoint(point)
  } catch {
    return null
  }
}

export function syncOverlayToPointerDisplay<D extends DisplayLike>(input: {
  follower: PointerDisplayFollower<D>
  now: number
  screen: { getAllDisplays(): D[]; getDisplayNearestPoint(point: DisplayPoint): D }
  pinnedDisplay: D | null
  windowDisplay: D
  cursor: DisplayPoint
  layout: OverlayLayout
  islandResting: boolean
  windowVisible: boolean
  settingsSurfaceOpen: boolean
  windowMinimized: boolean
  bounds: { x: number; y: number; width: number; height: number }
  moveParked: (display: D) => void
  moveBar: (display: D, bounds: { width: number; height: number }) => void
}): D {
  const cursorDisplay = displayUnderPoint(input.screen, input.cursor)
  if (!cursorDisplay) return input.windowDisplay
  const target = input.follower.step({
    now: input.now,
    pinnedDisplay: input.pinnedDisplay,
    displayCount: input.screen.getAllDisplays().length,
    windowDisplay: input.windowDisplay,
    cursorDisplay,
    layout: input.layout,
    islandResting: input.islandResting,
    windowVisible: input.windowVisible,
    settingsSurfaceOpen: input.settingsSurfaceOpen,
    windowMinimized: input.windowMinimized
  })
  if (!target) return input.windowDisplay
  if (overlayUsesHover(input.layout)) input.moveParked(target)
  else input.moveBar(target, input.bounds)
  return target
}
