/**
 * The app's one display target: Electron's `screen` and the `showOnDisplay` setting behind the pure rules in
 * ./display-target. The screen module is unusable before the app is ready, so it is reached only through the
 * port below and the target starts listening to screen events on first use (always after ready).
 */
import { screen } from 'electron'
import { showOnDisplaySchema } from '@shared/display-target-schema'
import { clampToDisplay, clampToDisplays, type DisplayRect } from '@shared/display-target'
import {
  createDisplayTarget,
  followPinnedDisplay,
  placeWindowOn,
  type DisplayTarget,
  type ScreenPort
} from './display-target'
import { getSettings, setSettings } from './store'

const port: ScreenPort<Electron.Display> = {
  getAllDisplays: () => screen.getAllDisplays(),
  getPrimaryDisplay: () => screen.getPrimaryDisplay(),
  getCursorScreenPoint: () => screen.getCursorScreenPoint(),
  getDisplayNearestPoint: (p) => screen.getDisplayNearestPoint(p),
  getDisplayMatching: (r) => screen.getDisplayMatching(r),
  on: (event, listener) => screen.on(event as 'display-added', listener),
  removeListener: (event, listener) => screen.removeListener(event as 'display-added', listener)
}

const core = createDisplayTarget<Electron.Display>({
  screen: port,
  readPref: () => {
    const parsed = showOnDisplaySchema.safeParse((getSettings() as { showOnDisplay?: unknown }).showOnDisplay ?? null)
    return parsed.success ? parsed.data : null
  },
  writePref: (pref) => void setSettings({ showOnDisplay: pref })
})

let started = false
const ensure = (): void => {
  if (started) return
  started = true
  try {
    core.start()
  } catch {
    /* no screen module (headless): pointer mode keeps working through the port's own fallbacks */
  }
}

export const displayTarget: DisplayTarget<Electron.Display> = {
  current: () => (ensure(), core.current()),
  pinned: () => (ensure(), core.pinned()),
  displayFor: (bounds) => (ensure(), core.displayFor(bounds)),
  actual: (bounds) => core.actual(bounds),
  choices: () => (ensure(), core.choices()),
  refresh: () => (ensure(), core.refresh()),
  onChange: (listener) => (ensure(), core.onChange(listener)),
  start: ensure,
  dispose: () => core.dispose()
}

/** Moves a window onto the chosen display when it is on another one; returns the display it belongs to. A window
 *  that straddles two displays (or hangs off one that was unplugged) is first put wholly on one (F11), so a display
 *  added, removed or resized never leaves the bar cut in two. */
export const followDisplayTarget = (win: Parameters<typeof followPinnedDisplay>[0]): Electron.Display => {
  containOnOneDisplay(win)
  return followPinnedDisplay(win, displayTarget)
}

/** F11: a rect computed for `display`, held wholly inside its bounds. The bar sits in the menu-bar band, so the
 *  display bounds rather than the work area: a rect built from another display's metrics never reaches a window
 *  constructor straddling two displays. */
export const clampToDisplayBounds = (rect: DisplayRect, display: Electron.Display): DisplayRect =>
  clampToDisplay(rect, display, 'bounds')

/** F11: moves `win` wholly onto the one display holding its centre when it straddles two, or hangs off a display
 *  that was unplugged. One setBounds, and none when it already fits. Safe before or after the first show. */
export function containOnOneDisplay(
  win: {
    isDestroyed?(): boolean
    getBounds(): DisplayRect
    setBounds(bounds: DisplayRect, animate?: boolean): void
  },
  platform: NodeJS.Platform = process.platform
): void {
  if (win.isDestroyed?.()) return
  const b = win.getBounds()
  const next = clampToDisplays(b, screen.getAllDisplays(), screen.getDisplayMatching(b), 'bounds')
  if (next.x !== b.x || next.y !== b.y || next.width !== b.width || next.height !== b.height)
    placeWindowOn(win, next, platform)
}
