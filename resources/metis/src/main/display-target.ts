/**
 * The one place that decides which display Métis shows on. Every window asks here instead of calling
 * `screen.getPrimaryDisplay()` or reading the pointer itself. It holds no Electron import: the `screen` is passed
 * in, so two- and three-display layouts (negative origins, mixed scale factors, removal and return) are tested
 * with a fake one. The pure rules are in @shared/display-target.
 *
 * Pointer mode (the default) keeps the long-standing behaviour: a new window opens on the display under the pointer,
 * and an existing window stays where it is. A chosen display is the target of every window; if it is unplugged the
 * pointer's display stands in, and the windows go back as soon as the display returns.
 */
import {
  centeredTopRect,
  displayOptions,
  findPreferred,
  prefFromDisplay,
  resolveDisplay,
  type DisplayChoices,
  type DisplayLike,
  type DisplayPoint,
  type DisplayPref,
  type DisplayRect
} from '@shared/display-target'

export interface ScreenPort<D extends DisplayLike> {
  getAllDisplays(): D[]
  getPrimaryDisplay(): D
  getCursorScreenPoint(): DisplayPoint
  getDisplayNearestPoint(point: DisplayPoint): D
  getDisplayMatching(rect: DisplayRect): D
  on(event: string, listener: () => void): unknown
  removeListener(event: string, listener: () => void): unknown
}

export interface DisplayTargetDeps<D extends DisplayLike> {
  screen: ScreenPort<D>
  /** The saved choice (`showOnDisplay`); null or anything unreadable is pointer mode. */
  readPref(): DisplayPref | null
  /** Stores a refreshed choice after the same monitor came back under a new id. */
  writePref?(pref: DisplayPref): void
}

export interface DisplayTarget<D extends DisplayLike> {
  /** Where a NEW window goes: the chosen display, else the one under the pointer. Never throws. */
  current(): D
  /** The display every window is held to: null in pointer mode (windows stay put), else the chosen or fallback one. */
  pinned(): D | null
  /** The display a window with these bounds belongs on: the pinned one, else the one it is already on. */
  displayFor(bounds: DisplayRect): D
  /** The display these bounds are actually on, whatever the choice. */
  actual(bounds: DisplayRect): D
  choices(): DisplayChoices
  /** Re-reads the saved choice and the displays (call after a settings write); notifies when the target moved. */
  refresh(): void
  /** Subscribe to target changes (setting changed, chosen display added or removed). Returns the unsubscribe. */
  onChange(listener: () => void): () => void
  /** Subscribe to screen events. Idempotent. */
  start(): void
  dispose(): void
}

const SCREEN_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'] as const

export function createDisplayTarget<D extends DisplayLike>(deps: DisplayTargetDeps<D>): DisplayTarget<D> {
  const listeners = new Set<() => void>()
  const unsubscribers: Array<() => void> = []
  let lastKey = ''

  const readPref = (): DisplayPref | null => {
    try {
      return deps.readPref()
    } catch {
      return null
    }
  }
  const displays = (): D[] => {
    try {
      return deps.screen.getAllDisplays()
    } catch {
      return []
    }
  }
  const pointerDisplay = (): D => {
    const { screen } = deps
    try {
      return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    } catch {
      return screen.getPrimaryDisplay()
    }
  }
  const resolve = () => resolveDisplay(displays(), readPref(), pointerDisplay())

  /** A re-plugged monitor under a new id is remembered under that id from now on. */
  const rebind = (): void => {
    const pref = readPref()
    const found = findPreferred(displays(), pref)
    if (!pref || !found || found.id === pref.id) return
    try {
      deps.writePref?.(prefFromDisplay(found))
    } catch {
      /* the choice still resolves by label and size */
    }
  }

  const key = (): string => {
    const pref = readPref()
    if (!pref) return 'pointer'
    const { display, source } = resolve()
    return `${source}:${display.id}`
  }

  const refresh = (): void => {
    rebind()
    const next = key()
    if (next === lastKey) return
    lastKey = next
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        /* one surface's failure must not stop the others following */
      }
    }
  }

  return {
    current: () => resolve().display,
    pinned: () => (readPref() ? resolve().display : null),
    displayFor(bounds) {
      const pinned = readPref() ? resolve().display : null
      return pinned ?? deps.screen.getDisplayMatching(bounds)
    },
    actual: (bounds) => deps.screen.getDisplayMatching(bounds),
    choices() {
      const all = displays()
      const { display, source } = resolve()
      return { options: displayOptions(all), activeId: display.id, fallback: source === 'fallback' }
    },
    refresh,
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    start() {
      if (unsubscribers.length > 0) return
      lastKey = key()
      for (const event of SCREEN_EVENTS) {
        deps.screen.on(event, refresh)
        unsubscribers.push(() => deps.screen.removeListener(event, refresh))
      }
    },
    dispose() {
      for (const unsubscribe of unsubscribers.splice(0)) unsubscribe()
      listeners.clear()
    }
  }
}

/**
 * Put a window's bounds on another display. A move across displays of different scale factors is applied twice on
 * Windows: the first call moves the window and Windows rescales its size by the DPI of the display it left, the
 * second sets the intended size on the display it is now on. macOS positions in points and needs one call.
 */
export function placeWindowOn(
  win: { setBounds(bounds: DisplayRect, animate?: boolean): void },
  rect: DisplayRect,
  platform: NodeJS.Platform = process.platform
): void {
  win.setBounds(rect, false)
  if (platform === 'win32') win.setBounds(rect, false)
}

/**
 * Moves `win` onto the pinned display (top centre of it, size kept) when it is on another one, and returns the display
 * it now belongs to. Pointer mode never moves it. The window's own park or stage logic then refines the position.
 */
export function followPinnedDisplay<D extends DisplayLike>(
  win: { setBounds(bounds: DisplayRect, animate?: boolean): void; getBounds(): DisplayRect },
  target: DisplayTarget<D>,
  platform: NodeJS.Platform = process.platform
): D {
  const bounds = win.getBounds()
  const here = target.actual(bounds)
  const pinned = target.pinned()
  if (!pinned || pinned.id === here.id) return here
  placeWindowOn(win, centeredTopRect(pinned.workArea, bounds), platform)
  return pinned
}
