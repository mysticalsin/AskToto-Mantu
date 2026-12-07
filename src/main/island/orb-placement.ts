/**
 * island/orb-placement.ts: placement helpers for the dragged Bar anchor and the settled orb. Split out
 * of geometry.ts (which sits at the 800-line ceiling); no Electron imports, plain numbers and rects only.
 */

import type { OverlayLayout } from '@shared/overlay-chrome'
import { overlayUsesHover } from '@shared/overlay-chrome'
import {
  CIRCLE_REST_SHADOW_PAD_PX,
  minimizedCircleRestBounds,
  overlayOrbRestIsCircle,
  parseOverlayOrbStyle
} from '@shared/overlay-orb'
import { clampAxisMargin, hoverRestTop, slideWithinMargin, topClamp, type DisplayMetrics, type Rect } from './geometry'

/**
 * The y `resizeTo` writes. Resting Hide/Island sit at the physical top (the hover hit). A Bar the user dragged
 * keeps its own anchor (slid inside the work area by the edge margin, so a growing bar returns when it
 * shrinks): every collapse, expand and content resize used to teleport it back to the top clamp. Hide/Island
 * cannot be dragged, so they never use the anchor; revealed chrome sits at the top clamp (islandSafeTop).
 */
export function resizeTopY(input: {
  layout: OverlayLayout
  islandResting: boolean
  anchorY: number | null
  height: number
  metrics: DisplayMetrics
  topMargin: number
  edgeMargin: number
}): number {
  if (input.islandResting) return hoverRestTop(input.metrics)
  if (input.anchorY !== null && !overlayUsesHover(input.layout)) {
    return slideWithinMargin(input.anchorY, input.height, input.metrics.workArea, input.edgeMargin)
  }
  return topClamp(input.layout, input.metrics, input.topMargin)
}

/**
 * True when the orb square (the window inset by its shadow `pad` on every side) lies entirely on the union of
 * the work areas. `isReachable` keeps only a margin (40px) of a window on screen, which let the 51px circle
 * rest hang 11px off an edge and clip the orb. Union coverage keeps a drag across the seam of two adjacent
 * displays legal. Work areas never overlap, so summing their intersections is exact.
 */
export function isOrbFullyVisible(
  x: number,
  y: number,
  width: number,
  height: number,
  workAreas: Rect[],
  pad: number
): boolean {
  const ox = x + pad
  const oy = y + pad
  const ow = Math.max(0, width - pad * 2)
  const oh = Math.max(0, height - pad * 2)
  let covered = 0
  for (const wa of workAreas) {
    const w = Math.min(ox + ow, wa.x + wa.width) - Math.max(ox, wa.x)
    const h = Math.min(oy + oh, wa.y + wa.height) - Math.max(oy, wa.y)
    if (w > 0 && h > 0) covered += w * h
  }
  return covered >= ow * oh
}

/**
 * Where a settled Circle rest lands: fully on ONE display's work area (the one it overlaps most), never on a
 * menu-bar strip, the Dock, or a seam. Positions already fully inside that work area are returned unchanged.
 */
export function settleOrbPosition(win: Rect, pad: number, workAreas: Rect[]): { x: number; y: number } {
  let best = workAreas[0]
  let bestArea = -1
  for (const wa of workAreas) {
    const w = Math.min(win.x + win.width, wa.x + wa.width) - Math.max(win.x, wa.x)
    const h = Math.min(win.y + win.height, wa.y + wa.height) - Math.max(win.y, wa.y)
    const area = w > 0 && h > 0 ? w * h : 0
    if (area > bestArea) {
      bestArea = area
      best = wa
    }
  }
  if (!best) return { x: win.x, y: win.y }
  return {
    x: clampAxisMargin(win.x, win.width, best.x, best.width, win.width - pad),
    y: clampAxisMargin(win.y, win.height, best.y, best.height, win.height - pad)
  }
}

/** The shadow padding on each side of the orb inside its Circle rest window. */
export const ORB_PAD_PX = CIRCLE_REST_SHADOW_PAD_PX / 2

/** True while collapsed to the Circle rest (a minimized Bar in the Circle orb style). */
export function circleRestActive(minimized: boolean, layout: string, orbStyle: unknown): boolean {
  return minimized && overlayOrbRestIsCircle(layout, parseOverlayOrbStyle(orbStyle))
}

/**
 * The fixed Circle rest square while minimized, or null. The minimized renderer's 41 + padding height report
 * must not re-grow it; pinned only at the circle width, so a hugged toast or prompt (wider) keeps its own
 * height report.
 */
export function circleRestAt(
  minimized: boolean,
  layout: string,
  orbStyle: unknown,
  currentWidth: number
): { width: number; height: number } | null {
  const size = minimized ? minimizedCircleRestBounds({ layout, style: parseOverlayOrbStyle(orbStyle) }) : null
  return size && currentWidth === size.width ? size : null
}

/**
 * Where a drag lands. Free movement anywhere that keeps the window reachable on SOME display (a drag clean
 * across to a neighboring monitor, or over the gap between two), not just the one the window started on. The
 * Circle rest keeps its whole orb on a display (the 40px margin let the 51px window hang 11px off an edge);
 * during the drag it may cross onto any display, including the menu-bar strip of a stacked one (the union of
 * BOUNDS; a work-area union pushed it back each frame) and is clamped fully onto one work area when the drag
 * ends or the window resizes. A fling past every display pulls back onto the display nearest the ATTEMPTED
 * position, so a fast drag lands on whichever monitor it was headed toward.
 */
export function resolveDragBounds(input: {
  from: Rect
  dx: number
  dy: number
  circle: boolean
  edgeMargin: number
  isReachable: (x: number, y: number, width: number, height: number) => boolean
  screen: {
    getAllDisplays: () => { bounds: Rect }[]
    getDisplayMatching: (rect: Rect) => { bounds: Rect; workArea: Rect }
  }
  refit: (next: Rect) => Rect
}): Rect {
  const { from: b, circle } = input
  const x = b.x + input.dx
  const y = b.y + input.dy
  const reachable = circle
    ? isOrbFullyVisible(
        x,
        y,
        b.width,
        b.height,
        input.screen.getAllDisplays().map((d) => d.bounds),
        ORB_PAD_PX
      )
    : input.isReachable(x, y, b.width, b.height)
  if (reachable) return input.refit({ ...b, x, y })
  const target = input.screen.getDisplayMatching({ x, y, width: b.width, height: b.height })
  const area = circle ? target.bounds : target.workArea
  const margin = circle ? b.width - ORB_PAD_PX : input.edgeMargin
  return input.refit({
    ...b,
    x: clampAxisMargin(x, b.width, area.x, area.width, margin),
    y: clampAxisMargin(y, b.height, area.y, area.height, margin)
  })
}

/** The saved anchor, as one value so a failed window swap can put it back. */
export interface UserAnchorState {
  y: number | null
  displayId: number | null
}

/**
 * The top edge the user last put the overlay at, with the display it was set on: a reconciler move to another
 * display makes the anchor stale, so `on` ignores it there. `window` and `screen` are the live Electron
 * lookups, kept out of this module.
 */
export function createUserAnchor(
  window: () => { isDestroyed(): boolean; getBounds(): Rect } | null,
  screen: { getDisplayMatching(bounds: Rect): { id: number } }
): {
  set: (y: number | null, displayId?: number) => void
  on: (displayId: number) => number | null
  save: () => UserAnchorState
  restore: (state: UserAnchorState) => void
} {
  let state: UserAnchorState = { y: null, displayId: null }
  return {
    set: (y, displayId) => {
      const w = window()
      state = {
        y,
        displayId:
          y === null || !w || w.isDestroyed() ? null : (displayId ?? screen.getDisplayMatching(w.getBounds()).id)
      }
    },
    on: (displayId) => (state.displayId === displayId ? state.y : null),
    save: () => state,
    restore: (saved) => {
      state = saved
    }
  }
}
