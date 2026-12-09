import { OVERLAY_REST_BACKGROUND, settingsOpenedHeight, settingsSurfaceMinSize } from '@shared/settings-bounds'
import { clampHeight, type Rect } from './geometry'

/** The native calls the overlay surface makes; an Electron BrowserWindow satisfies it. */
export interface OverlaySurfaceWindow {
  getBounds(): Rect
  setBounds(bounds: Rect, animate?: boolean): void
  setMinimumSize(width: number, height: number): void
  isVisible(): boolean
  showInactive(): void
  getOpacity(): number
  setOpacity(opacity: number): void
  getBackgroundColor(): string
  setBackgroundColor(color: string): void
}

export type OverlayChromeSetter = Pick<OverlaySurfaceWindow, 'setBackgroundColor' | 'setOpacity'>

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

const appliedBackgrounds = new WeakMap<object, string>()

function normalizeBackground(color: string): string {
  return color.trim().toLowerCase()
}

function backgroundIs(w: OverlaySurfaceWindow, normalized: string): boolean {
  if (appliedBackgrounds.get(w) !== normalized) return false
  try {
    return w.getBackgroundColor().trim().toLowerCase() === normalized.slice(0, 7)
  } catch {
    return true
  }
}

/** Chrome setters that never re-apply a value the window already has. The overlay re-applies its chrome on
 *  every reveal, park and surface change, and a repeated setBackgroundColor/setOpacity repaints the whole
 *  native surface. getBackgroundColor drops alpha (so #000000 and #00000000 look identical); caching the
 *  full RGBA string per window preserves alpha transitions while still skipping unchanged paints. */
export function skipUnchangedChrome(w: OverlaySurfaceWindow): OverlayChromeSetter {
  return {
    setBackgroundColor: (color) => {
      const normalized = normalizeBackground(color)
      if (!backgroundIs(w, normalized)) {
        w.setBackgroundColor(color)
        appliedBackgrounds.set(w, normalized)
      }
    },
    setOpacity: (opacity) => {
      if (w.getOpacity() !== opacity) w.setOpacity(opacity)
    }
  }
}

/** Transparent rest chrome, opacity first: a window leaving Settings for the Hide park drops to opacity 0
 *  while it still has the Settings frame, so neither the rest background nor the park bounds that follow is
 *  ever shown at a size the window is about to leave. */
export function applyRestChrome(chrome: OverlayChromeSetter, background: string, opacity: number): void {
  chrome.setOpacity(opacity)
  chrome.setBackgroundColor(background)
}

/** Settings chrome: the window stays transparent at opacity 1 and the sheet paints its own #120022 surface. An
 *  opaque window fill painted the gutter, the rounded corner wedges and the shadow area as a black rectangle. */
export function applySettingsSurfaceChrome(chrome: OverlayChromeSetter): void {
  chrome.setBackgroundColor(OVERLAY_REST_BACKGROUND)
  chrome.setOpacity(1)
}

/** Reveal order: bounds, then visibility, then chrome. The window keeps its parked opacity (0 for Hide) and
 *  stays hidden until it has its revealed bounds, so the parked frame is never shown and then resized as a
 *  second hard cut. Bounds the window already has (below the notch, or the open drawer) are not re-applied,
 *  which would fight the OS clamp. A hidden window (LSUIElement, tray Show/Hide) is shown with showInactive,
 *  never show+focus. */
export function revealOverlaySurface(w: OverlaySurfaceWindow, next: Rect, applyChrome: () => void): void {
  if (!sameRect(w.getBounds(), next)) w.setBounds(next, false)
  try {
    if (!w.isVisible()) w.showInactive()
  } catch {
    /* headless */
  }
  applyChrome()
}

/** The Settings surface: the settingsOpenRect `open` at its content height (normalised by the caller with
 *  settingsContentHeight; the open rect's 800 px by default), capped to the work area like every overlay
 *  height. Opening Settings and every later content resize use it, so the two agree: on a display shorter
 *  than 800 px (a 1024×768 Windows screen) Settings opened at 800 and the renderer's first resize then cut it
 *  to the work-area height at opacity 1. */
export function fitSettingsSurface(
  open: Rect,
  workAreaHeight: number,
  minHeight: number,
  contentHeight = open.height
): Rect {
  const fitted = clampHeight(contentHeight, workAreaHeight, minHeight)
  if (!Number.isFinite(fitted) || !Number.isFinite(workAreaHeight) || workAreaHeight <= 0) {
    return { ...open, height: fitted }
  }
  // clampHeight's 44px floor can exceed a tiny work area. The window must still fit.
  return { ...open, height: Math.min(fitted, workAreaHeight) }
}

/** Settings resizes before its chrome (opacity 1): applied first, the old bar or park bounds showed for a frame. */
export function openOverlaySettingsSurface(
  w: OverlaySurfaceWindow,
  rect: Rect,
  applyChrome: () => void,
  workAreaHeight = rect.height
): void {
  const min = settingsSurfaceMinSize(rect.height, workAreaHeight, rect.width)
  try {
    w.setMinimumSize(min.width, min.height)
  } catch {
    /* headless */
  }
  const height = settingsOpenedHeight(rect.height, min.height, workAreaHeight)
  w.setBounds(height === rect.height ? rect : { ...rect, height }, false)
  applyChrome()
}
