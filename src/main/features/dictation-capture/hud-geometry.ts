/**
 * Where the dictation HUD sits and how its window is built on each platform. Pure: Electron's `screen` and
 * `BrowserWindow` are read and driven elsewhere (dictation-hud-window.ts), so these decisions are unit-tested for
 * both macOS and Windows.
 */
import type { DictationHudStyle, DictationPillLayout, GlassOrbSize } from '@shared/dictation-options'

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

export interface CaretRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly unit?: 'dip' | 'px'
}

export interface HudPlacementOptions {
  readonly style?: DictationHudStyle
  readonly pillLayout?: DictationPillLayout
  readonly glassSize?: GlassOrbSize
  readonly caretRect?: CaretRect | null
  readonly fieldRect?: CaretRect | null
  readonly scaleFactor?: number
  readonly platform?: NodeJS.Platform
  readonly magneticOffset?: Point | null
}

/** The HUD is a small pill; it never needs more room than this by default. */
export const HUD_WINDOW_SIZE = { width: 240, height: 56 } as const
/** Distance from the bottom edge of the work area (clear of the Dock and the taskbar, which the work area excludes). */
export const HUD_BOTTOM_MARGIN = 28
/** Safe inset from horizontal screen margins for magnetic snapping and left-edge strips. */
export const HUD_EDGE_INSET = 10
/** Magnetic snapping radius for draggable bottom pills. */
export const HUD_MAGNETIC_SNAP_PX = 28
/** Throw-snap projection horizon (seconds) and maximum throw travel (px) for Floating Glass Circle (V3). */
export const THROW_SNAP_HORIZON_SEC = 0.18
export const THROW_SNAP_MAX_PX = 240

const CARET_WINDOW_SIZE = { width: 220, height: 52 } as const
const SLIT_WINDOW_SIZE = { width: 84, height: 14 } as const
const CIRCLE_WINDOW_SIZE = { width: 96, height: 96 } as const
const SLIVER_WINDOW_SIZE = { width: 28, height: 44 } as const
const PIP_WINDOW_SIZE = { width: 32, height: 32 } as const

const GLASS_ORB_WINDOW_SIZES: Record<GlassOrbSize, { readonly width: number; readonly height: number }> = {
  small: { width: 56, height: 56 },
  medium: { width: 72, height: 72 },
  large: { width: 92, height: 92 }
}

const DEFAULT_AREA: Rect = { x: 0, y: 0, width: 1280, height: 800 }

const contains = (rect: Rect, point: Point): boolean =>
  point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** Convert physical pixel rects from Windows UIA / Win32 into logical DIP coordinates. */
export function normalizeCaretRectToDip(
  rect: CaretRect,
  scaleFactor = 1,
  platform: NodeJS.Platform = process.platform
): Rect {
  const safeScale =
    platform === 'win32' && rect.unit === 'px' && Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1
  return {
    x: rect.x / safeScale,
    y: rect.y / safeScale,
    width: rect.width / safeScale,
    height: rect.height / safeScale
  }
}

/**
 * Guard against stale, off-screen, or bogus Accessibility rects (e.g. Electron (0,0) before unlock, or a huge root pane).
 */
export function isPlausibleCaretRect(
  rect: CaretRect | null | undefined,
  workArea: Rect,
  scaleFactor = 1,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!rect) return false
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return false
  }
  const dip = normalizeCaretRectToDip(rect, scaleFactor, platform)
  if (dip.width < 0 || dip.height <= 0) return false
  if (dip.height > Math.min(420, workArea.height)) return false
  if (dip.width > workArea.width) return false
  // Reject (0,0) degenerate origin rects when the work area is clearly inset or larger than a hairline
  if (dip.x === 0 && dip.y === 0 && dip.width === 0 && dip.height <= 1) return false
  const margin = 48
  const withinX = dip.x + dip.width >= workArea.x - margin && dip.x <= workArea.x + workArea.width + margin
  const withinY = dip.y + dip.height >= workArea.y - margin && dip.y <= workArea.y + workArea.height + margin
  return withinX && withinY
}

/** Window dimensions for a given presence style and display work area. */
export function hudSizeForStyle(
  _area: Rect,
  opts: Pick<HudPlacementOptions, 'style' | 'glassSize'> = {}
): { readonly width: number; readonly height: number } {
  const style = opts.style ?? 'pill'
  switch (style) {
    case 'caret':
      return CARET_WINDOW_SIZE
    case 'glass':
      return GLASS_ORB_WINDOW_SIZES[opts.glassSize ?? 'medium']
    case 'circle':
      return CIRCLE_WINDOW_SIZE
    case 'sliver':
      return SLIVER_WINDOW_SIZE
    case 'pip':
      return PIP_WINDOW_SIZE
    case 'slit':
      return SLIT_WINDOW_SIZE
    case 'pill':
    default:
      return HUD_WINDOW_SIZE
  }
}

/**
 * Pure inertial throw-snap for Floating Glass Circle (V3): projects `origin` forward by `velocity * 0.18s`
 * (capped at 240px travel) and snaps cleanly to the nearest of 9 anchor points (4 corners, 4 edge midpoints,
 * and center) wholly inside `workArea`.
 */
export function projectThrowSnap(
  origin: Point,
  velocity: Point,
  workArea: Rect,
  size: { readonly width: number; readonly height: number } = CIRCLE_WINDOW_SIZE
): Rect {
  const width = Math.min(size.width, workArea.width)
  const height = Math.min(size.height, workArea.height)
  const vx = Number.isFinite(velocity.x) ? velocity.x : 0
  const vy = Number.isFinite(velocity.y) ? velocity.y : 0
  const rawDx = vx * THROW_SNAP_HORIZON_SEC
  const rawDy = vy * THROW_SNAP_HORIZON_SEC
  const dist = Math.hypot(rawDx, rawDy)
  const scale = dist > THROW_SNAP_MAX_PX && dist > 0 ? THROW_SNAP_MAX_PX / dist : 1
  const projectedX = (Number.isFinite(origin.x) ? origin.x : workArea.x) + rawDx * scale
  const projectedY = (Number.isFinite(origin.y) ? origin.y : workArea.y) + rawDy * scale

  const minX = workArea.x + HUD_EDGE_INSET
  const maxX = Math.max(minX, workArea.x + workArea.width - width - HUD_EDGE_INSET)
  const midX = Math.round((minX + maxX) / 2)
  const minY = workArea.y + HUD_EDGE_INSET
  const maxY = Math.max(minY, workArea.y + workArea.height - height - HUD_EDGE_INSET)
  const midY = Math.round((minY + maxY) / 2)

  const xs = [minX, midX, maxX]
  const ys = [minY, midY, maxY]
  let bestX = midX
  let bestY = maxY
  let bestDist = Infinity
  for (const ax of xs) {
    for (const ay of ys) {
      const d = Math.hypot(projectedX - ax, projectedY - ay)
      if (d < bestDist) {
        bestDist = d
        bestX = ax
        bestY = ay
      }
    }
  }
  return {
    x: Math.round(clamp(bestX, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(bestY, workArea.y, workArea.y + workArea.height - height)),
    width,
    height
  }
}

/**
 * Snap a dragged pill rect magnetically to horizontal center, safe left/right margins, and the bottom safe band
 * above the Dock/Taskbar, always remaining wholly inside `workArea`.
 */
export function snapPillToMagneticAnchor(
  candidate: Rect,
  workArea: Rect,
  snapThresholdPx = HUD_MAGNETIC_SNAP_PX
): Rect {
  const width = Math.min(candidate.width, workArea.width)
  const height = Math.min(candidate.height, workArea.height)
  const minX = workArea.x + HUD_EDGE_INSET
  const maxX = Math.max(minX, workArea.x + workArea.width - width - HUD_EDGE_INSET)
  const minY = workArea.y + HUD_EDGE_INSET
  const maxY = Math.max(minY, workArea.y + workArea.height - height - HUD_EDGE_INSET)
  const centerX = Math.round(workArea.x + (workArea.width - width) / 2)
  const bottomY = Math.max(workArea.y, Math.round(workArea.y + workArea.height - height - HUD_BOTTOM_MARGIN))

  let x = clamp(Math.round(candidate.x), workArea.x, workArea.x + workArea.width - width)
  let y = clamp(Math.round(candidate.y), workArea.y, workArea.y + workArea.height - height)

  if (Math.abs(x - centerX) <= snapThresholdPx) x = centerX
  else if (Math.abs(x - minX) <= snapThresholdPx) x = minX
  else if (Math.abs(x - maxX) <= snapThresholdPx) x = maxX

  if (Math.abs(y - bottomY) <= snapThresholdPx) y = bottomY
  else if (Math.abs(y - minY) <= snapThresholdPx) y = minY
  else if (Math.abs(y - maxY) <= snapThresholdPx) y = maxY

  return { x, y, width, height }
}

/**
 * 3-tier anchor fallback for Caret Dot (`hudStyle: 'caret'`):
 *   1. Validated native `caretRect` (converted from physical px on win32)
 *   2. Validated focused `fieldRect` (bottom-right of field)
 *   3. Bottom-center fallback inside `workArea`
 */
export function resolveCaretAnchor(input: {
  readonly workArea: Rect
  readonly size: { readonly width: number; readonly height: number }
  readonly caretRect?: CaretRect | null
  readonly fieldRect?: CaretRect | null
  readonly scaleFactor?: number
  readonly platform?: NodeJS.Platform
}): { readonly rect: Rect; readonly tier: 'caret' | 'field' | 'fallback' } {
  const { workArea, size, scaleFactor = 1, platform = process.platform } = input
  const width = Math.min(size.width, workArea.width)
  const height = Math.min(size.height, workArea.height)
  const clampInside = (rawX: number, rawY: number): Rect => ({
    x: Math.round(clamp(rawX, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(rawY, workArea.y, workArea.y + workArea.height - height)),
    width,
    height
  })

  if (isPlausibleCaretRect(input.caretRect, workArea, scaleFactor, platform)) {
    const dip = normalizeCaretRectToDip(input.caretRect!, scaleFactor, platform)
    // Position the 16x16 dot cleanly right beside the caret line without covering typed characters.
    return {
      tier: 'caret',
      rect: clampInside(dip.x + Math.min(dip.width, 16) + 8, dip.y + Math.max(0, dip.height - 20) / 2 - 14)
    }
  }

  if (isPlausibleCaretRect(input.fieldRect, workArea, scaleFactor, platform)) {
    const dip = normalizeCaretRectToDip(input.fieldRect!, scaleFactor, platform)
    return {
      tier: 'field',
      rect: clampInside(dip.x + dip.width - 28, dip.y + dip.height - 28)
    }
  }

  return {
    tier: 'fallback',
    rect: hudPlacement([workArea], { x: workArea.x, y: workArea.y }, size)
  }
}

/**
 * The HUD sits at the bottom centre of the display the pointer is on (a person dictates where they are looking), kept
 * wholly inside that display's work area. With no display under the pointer it uses the first one.
 */
export function hudPlacement(
  workAreas: readonly Rect[],
  pointer: Point,
  size: { readonly width: number; readonly height: number } = HUD_WINDOW_SIZE
): Rect {
  const area = workAreas.find((rect) => contains(rect, pointer)) ?? workAreas[0] ?? DEFAULT_AREA
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  const x = Math.round(area.x + (area.width - width) / 2)
  const y = Math.round(area.y + area.height - height - HUD_BOTTOM_MARGIN)
  return { x, y: Math.max(area.y, y), width, height }
}

/** Placement for all seven active presence styles. */
export function hudPlacementForStyle(workAreas: readonly Rect[], pointer: Point, opts: HudPlacementOptions = {}): Rect {
  const area = workAreas.find((rect) => contains(rect, pointer)) ?? workAreas[0] ?? DEFAULT_AREA
  const size = hudSizeForStyle(area, opts)
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)

  const style = opts.style ?? 'pill'
  if (style === 'caret') {
    return resolveCaretAnchor({
      workArea: area,
      size: { width, height },
      caretRect: opts.caretRect,
      fieldRect: opts.fieldRect,
      scaleFactor: opts.scaleFactor,
      platform: opts.platform
    }).rect
  }
  if (style === 'slit') {
    const x = Math.round(area.x + (area.width - width) / 2)
    return { x, y: Math.max(area.y, area.y + area.height - height - 2), width, height }
  }
  if (style === 'sliver') {
    // Strictly left screen edge so Live Coach owns the right edge band untouched.
    const y = Math.round(area.y + (area.height - height) / 2)
    return { x: area.x, y: Math.max(area.y, y), width, height }
  }
  if (style === 'pip') {
    const scaleFactor = opts.scaleFactor ?? 1
    const platform = opts.platform ?? process.platform
    if (isPlausibleCaretRect(opts.fieldRect, area, scaleFactor, platform)) {
      const dip = normalizeCaretRectToDip(opts.fieldRect!, scaleFactor, platform)
      const rawX = dip.x + dip.width - 24 - Math.round(width / 2)
      const rawY = dip.y + 12
      return {
        x: Math.round(clamp(rawX, area.x, area.x + area.width - width)),
        y: Math.round(clamp(rawY, area.y, area.y + area.height - height)),
        width,
        height
      }
    }
    return {
      x: Math.round(clamp(area.x + area.width - 24 - Math.round(width / 2), area.x, area.x + area.width - width)),
      y: Math.round(clamp(area.y + 12, area.y, area.y + area.height - height)),
      width,
      height
    }
  }
  if (style === 'circle') {
    const base = hudPlacement([area], { x: area.x, y: area.y }, { width, height })
    if (opts.magneticOffset) {
      return projectThrowSnap(
        { x: base.x + opts.magneticOffset.x, y: base.y + opts.magneticOffset.y },
        { x: 0, y: 0 },
        area,
        { width, height }
      )
    }
    return base
  }
  if (style === 'glass') {
    return hudPlacement([area], { x: area.x, y: area.y }, { width, height })
  }

  const base = hudPlacement([area], { x: area.x, y: area.y }, { width, height })
  if (opts.magneticOffset) {
    return snapPillToMagneticAnchor(
      { x: base.x + opts.magneticOffset.x, y: base.y + opts.magneticOffset.y, width, height },
      area
    )
  }
  return base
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
  readonly minWidth: 1
  readonly minHeight: 1
  readonly backgroundColor: string
  /** Windows only: drop DWM thick frame on frameless transparent windows to prevent resize border flashes. */
  readonly thickFrame?: false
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
    minWidth: 1,
    minHeight: 1,
    backgroundColor: '#00000000'
  } as const
  if (platform === 'darwin') return { ...common, type: 'panel' }
  if (platform === 'win32') return { ...common, thickFrame: false }
  return common
}

/** Above full-screen apps on macOS ('screen-saver' level) and above the taskbar on Windows. */
export const HUD_ALWAYS_ON_TOP_LEVEL = 'screen-saver' as const
