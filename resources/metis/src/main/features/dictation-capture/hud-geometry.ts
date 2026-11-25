/**
 * Where the dictation HUD sits and how its window is built on each platform. Pure: Electron's `screen` and
 * `BrowserWindow` are read and driven elsewhere (hud-window.ts), so these decisions are unit-tested for both
 * macOS and Windows.
 */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface Point {
  readonly x: number
  readonly y: number
}

/** The HUD is a small pill; it never needs more room than this. */
export const HUD_WINDOW_SIZE = { width: 240, height: 56 } as const
/** Distance from the bottom edge of the work area (clear of the Dock and the taskbar, which the work area excludes). */
export const HUD_BOTTOM_MARGIN = 28

const contains = (rect: Rect, point: Point): boolean =>
  point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height

/**
 * The HUD sits at the bottom centre of the display the pointer is on (a person dictates where they are looking), kept
 * wholly inside that display's work area. With no display under the pointer it uses the first one.
 */
export function hudPlacement(workAreas: readonly Rect[], pointer: Point, size = HUD_WINDOW_SIZE): Rect {
  const area = workAreas.find((rect) => contains(rect, pointer)) ?? workAreas[0] ?? { x: 0, y: 0, width: 1280, height: 800 }
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  const x = Math.round(area.x + (area.width - width) / 2)
  const y = Math.round(area.y + area.height - height - HUD_BOTTOM_MARGIN)
  return { x, y: Math.max(area.y, y), width, height }
}

export interface HudWindowSpec {
  readonly show: false
  readonly frame: false
  readonly transparent: true
  readonly focusable: false
  readonly skipTaskbar: true
  readonly alwaysOnTop: true
  readonly resizable: false
  readonly movable: false
  readonly minimizable: false
  readonly maximizable: false
  readonly fullscreenable: false
  readonly hasShadow: false
  readonly backgroundColor: string
  /** macOS only: a panel never activates the app, so showing it cannot move the keyboard focus. */
  readonly type?: 'panel'
}

export function hudWindowSpec(platform: NodeJS.Platform): HudWindowSpec {
  const common = {
    show: false,
    frame: false,
    transparent: true,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#00000000'
  } as const
  return platform === 'darwin' ? { ...common, type: 'panel' } : common
}

/** Above full-screen apps on macOS ('screen-saver' level) and above the taskbar on Windows. */
export const HUD_ALWAYS_ON_TOP_LEVEL = 'screen-saver' as const
