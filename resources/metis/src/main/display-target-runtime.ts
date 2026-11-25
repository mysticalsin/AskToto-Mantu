/**
 * The app's one display target: Electron's `screen` and the `showOnDisplay` setting behind the pure rules in
 * ./display-target. The screen module is unusable before the app is ready, so it is reached only through the
 * port below and the target starts listening to screen events on first use (always after ready).
 */
import { screen } from 'electron'
import { showOnDisplaySchema } from '@shared/display-target-schema'
import { createDisplayTarget, followPinnedDisplay, type DisplayTarget, type ScreenPort } from './display-target'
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

/** Moves a window onto the chosen display when it is on another one; returns the display it belongs to. */
export const followDisplayTarget = (win: Parameters<typeof followPinnedDisplay>[0]): Electron.Display =>
  followPinnedDisplay(win, displayTarget)
