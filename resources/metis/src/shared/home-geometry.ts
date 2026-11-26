/**
 * home-geometry.ts — where the Home window opens and how its place is remembered per display (G51, R054).
 * Pure: no Electron, no DOM. Main hands in the displays' work areas; nothing here reads the screen.
 *
 * Invariants:
 * - Home always lies wholly inside one display's work area, so its title bar and controls are never clipped, on
 *   open, after a move, and after a display is removed or changes resolution.
 * - The default place is the top edge (DESIGN.md D-04: persistent UI stays at the top), centred, just below the band
 *   the overlay bar uses, so the always-on-top bar never covers Home's title bar.
 * - A remembered place is stored per display id, normalized to that display's work area (0..1), never as a raw
 *   desktop coordinate. Unknown, malformed or out-of-range entries are ignored, never trusted.
 * - The record is bounded: the oldest display entries fall away first.
 */
import { BAR_IDLE_HEIGHT_PX } from './overlay-chrome'

export interface HomeRect {
  x: number
  y: number
  width: number
  height: number
}

export interface HomeDisplay {
  id: number
  workArea: HomeRect
}

/** A remembered place: fractions of the work area, plus when it was saved (for the bound). */
export interface HomeBoundsEntry {
  x: number
  y: number
  width: number
  height: number
  at: number
}

export type HomeBoundsByDisplay = Record<string, HomeBoundsEntry>

export const HOME_DEFAULT_SIZE = { width: 880, height: 640 } as const
export const HOME_MIN_SIZE = { width: 640, height: 440 } as const
/** Breathing room from the work-area edges for the default place. */
export const HOME_EDGE_MARGIN_PX = 12
/** Default top: below the overlay bar's idle band, so the bar never sits over Home's title bar. */
export const HOME_TOP_INSET_PX = BAR_IDLE_HEIGHT_PX + 20
/** At most this many displays are remembered. */
export const HOME_BOUNDS_MAX_DISPLAYS = 16

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const fraction = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1

function validArea(wa: HomeRect): boolean {
  return finite(wa.x) && finite(wa.y) && finite(wa.width) && finite(wa.height) && wa.width > 0 && wa.height > 0
}

/** The rect moved and sized so it lies wholly inside the work area (never smaller than the minimum the area allows). */
export function clampHomeBounds(rect: HomeRect, wa: HomeRect): HomeRect {
  const minWidth = Math.min(HOME_MIN_SIZE.width, wa.width)
  const minHeight = Math.min(HOME_MIN_SIZE.height, wa.height)
  const width = Math.round(clamp(finite(rect.width) ? rect.width : HOME_DEFAULT_SIZE.width, minWidth, wa.width))
  const height = Math.round(clamp(finite(rect.height) ? rect.height : HOME_DEFAULT_SIZE.height, minHeight, wa.height))
  const x = Math.round(clamp(finite(rect.x) ? rect.x : wa.x, wa.x, wa.x + wa.width - width))
  const y = Math.round(clamp(finite(rect.y) ? rect.y : wa.y, wa.y, wa.y + wa.height - height))
  return { x, y, width, height }
}

/** The default place on a display: top edge, centred, below the bar band, inside the work area. */
export function defaultHomeBounds(wa: HomeRect): HomeRect {
  const width = Math.min(HOME_DEFAULT_SIZE.width, wa.width - 2 * HOME_EDGE_MARGIN_PX)
  const height = Math.min(HOME_DEFAULT_SIZE.height, wa.height - HOME_TOP_INSET_PX - HOME_EDGE_MARGIN_PX)
  return clampHomeBounds(
    { x: wa.x + Math.round((wa.width - width) / 2), y: wa.y + HOME_TOP_INSET_PX, width, height },
    wa
  )
}

/** The rect as fractions of the work area (what is persisted). */
export function normalizeHomeBounds(rect: HomeRect, wa: HomeRect, at: number): HomeBoundsEntry {
  const r = clampHomeBounds(rect, wa)
  return {
    x: clamp((r.x - wa.x) / wa.width, 0, 1),
    y: clamp((r.y - wa.y) / wa.height, 0, 1),
    width: clamp(r.width / wa.width, 0, 1),
    height: clamp(r.height / wa.height, 0, 1),
    at: Math.max(0, Math.round(finite(at) ? at : 0))
  }
}

/** A persisted entry, or null when it is malformed (a hand-edited or corrupted profile is ignored, not trusted). */
export function readHomeBoundsEntry(raw: unknown): HomeBoundsEntry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const e = raw as Record<string, unknown>
  if (!fraction(e.x) || !fraction(e.y) || !fraction(e.width) || !fraction(e.height)) return null
  if (e.width === 0 || e.height === 0) return null
  return { x: e.x, y: e.y, width: e.width, height: e.height, at: finite(e.at) && e.at >= 0 ? e.at : 0 }
}

/** Where Home opens on this display: its remembered place there, else the default, always inside the work area. */
export function resolveHomeBounds(display: HomeDisplay, saved: Readonly<Record<string, unknown>> | null): HomeRect {
  const wa = display.workArea
  const entry = saved ? readHomeBoundsEntry(saved[String(display.id)]) : null
  if (!entry) return defaultHomeBounds(wa)
  return clampHomeBounds(
    {
      x: wa.x + entry.x * wa.width,
      y: wa.y + entry.y * wa.height,
      width: entry.width * wa.width,
      height: entry.height * wa.height
    },
    wa
  )
}

/** The record with this display's place replaced, bounded to the most recently saved displays. */
export function rememberHomeBounds(
  saved: Readonly<Record<string, unknown>> | null,
  display: HomeDisplay,
  rect: HomeRect,
  at: number
): HomeBoundsByDisplay {
  const next: HomeBoundsByDisplay = {}
  for (const [key, value] of Object.entries(saved ?? {})) {
    const entry = readHomeBoundsEntry(value)
    if (entry && key !== String(display.id)) next[key] = entry
  }
  next[String(display.id)] = normalizeHomeBounds(rect, display.workArea, at)
  const keys = Object.keys(next)
  if (keys.length <= HOME_BOUNDS_MAX_DISPLAYS) return next
  const keep = new Set(
    keys.sort((a, b) => next[b].at - next[a].at || (a < b ? -1 : 1)).slice(0, HOME_BOUNDS_MAX_DISPLAYS)
  )
  for (const key of Object.keys(next)) if (!keep.has(key)) delete next[key]
  return next
}

function overlap(a: HomeRect, b: HomeRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function centreDistance(a: HomeRect, b: HomeRect): number {
  return Math.hypot(a.x + a.width / 2 - (b.x + b.width / 2), a.y + a.height / 2 - (b.y + b.height / 2))
}

/** The display a rect belongs to: the largest overlap with a work area, else the nearest one. Null with no display. */
export function homeDisplayFor(rect: HomeRect, displays: readonly HomeDisplay[]): HomeDisplay | null {
  const usable = displays.filter((d) => validArea(d.workArea))
  if (usable.length === 0) return null
  let best = usable[0]
  let bestOverlap = -1
  for (const d of usable) {
    const o = overlap(rect, d.workArea)
    if (
      o > bestOverlap ||
      (o === bestOverlap && centreDistance(rect, d.workArea) < centreDistance(rect, best.workArea))
    ) {
      best = d
      bestOverlap = o
    }
  }
  if (bestOverlap > 0) return best
  return usable.reduce((a, b) => (centreDistance(rect, b.workArea) < centreDistance(rect, a.workArea) ? b : a))
}

function inside(rect: HomeRect, wa: HomeRect): boolean {
  return (
    rect.x >= wa.x &&
    rect.y >= wa.y &&
    rect.x + rect.width <= wa.x + wa.width &&
    rect.y + rect.height <= wa.y + wa.height
  )
}

/**
 * After a display is added, removed or changes its work area: the rect Home must move to, or null when it is still
 * wholly inside a work area. A window left on a removed display goes to the display it now overlaps most (or the
 * nearest), at that display's remembered place or the default.
 */
export function rehomeBounds(
  current: HomeRect,
  displays: readonly HomeDisplay[],
  saved: Readonly<Record<string, unknown>> | null
): HomeRect | null {
  const display = homeDisplayFor(current, displays)
  if (!display) return null
  if (inside(current, display.workArea)) return null
  if (overlap(current, display.workArea) > 0) return clampHomeBounds(current, display.workArea)
  return resolveHomeBounds(display, saved)
}
