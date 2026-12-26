/**
 * cursor-watch.ts — pure hit-test + reveal/hide decision for the overlay hover rest.
 *
 * macOS menu bar / Dynamic Island often does not deliver mouseenter to an Electron
 * window, even at Y=0. Main polls `screen.getCursorScreenPoint()` and uses these
 * helpers. No Accessibility / CGEvent tap required.
 */

import type { OverlayLayout } from '@shared/overlay-chrome'
import { overlayUsesHover } from '@shared/overlay-chrome'
import type { OverlayPlacement } from '@shared/overlay-placement'
import { pointInRegion } from '@shared/right-edge-geometry'
import { RE_REVEAL_DWELL_MS, RE_UNHOVERED_REVEAL_GRACE_MS } from '@shared/right-edge-timing'
import { HOVER_ISLAND_HEIGHT_MAX_PX, type Rect } from './geometry'

/** Cap leftover 44px slabs so Teams mute at Y=40 still misses. Top edge only: the right-edge reveal band
 *  spans the drawer's height and must never be cut to 40 px. */
export function clampHoverRestRect(rect: Rect): Rect {
  const height = Math.min(rect.height, HOVER_ISLAND_HEIGHT_MAX_PX)
  if (height === rect.height) return rect
  return { ...rect, height }
}

/**
 * A tray Show/Hide `hide()` leaves the LSUIElement window invisible while
 * `islandResting` may still be false. Treat that as not revealed so top-edge
 * hover calls restoreBarWidth + showInactive instead of stay.
 */
export function overlayWatchTreatAsRevealed(islandResting: boolean, windowVisible: boolean): boolean {
  return !islandResting && windowVisible
}

export type CursorWatchDecision = 'reveal' | 'hide' | 'stay'

/** Reveal even when the hovering latch is stuck, if the window is still parked, hidden, or the 120×44 stub. */
export function overlayWatchNeedsRestore(input: {
  decision: CursorWatchDecision
  alreadyHovering: boolean
  islandResting: boolean
  windowVisible: boolean
  hugStub?: boolean
}): boolean {
  if (input.hugStub && (input.decision === 'reveal' || input.decision === 'stay')) return true
  if (input.decision !== 'reveal') return false
  if (!input.alreadyHovering) return true
  return input.islandResting || !input.windowVisible
}

/** Poll while hide/island is resting and the pointer is moving. 16–32ms — one frame-ish, no Accessibility tap. */
export const CURSOR_WATCH_INTERVAL_MS = 24
/**
 * A still pointer does not need a frame-rate poll. This stays at or under the top-edge dwell, so the
 * next move is noticed without a 40 Hz native call. METIS_PERF_CURSOR_WATCH_OFF=1 restores the fast poll.
 */
export const CURSOR_WATCH_IDLE_MS = 250
/**
 * A pointer that has not moved skips getBounds / getSettings until this budget, or until a reveal dwell
 * is already measuring. Between those ticks the poll waits CURSOR_WATCH_IDLE_MS. A real move uses the
 * frame poll again. This is the mid-session idle path, not the cold-start snapshot.
 */
export const CURSOR_WATCH_FULL_TICK_MS = 1_000
/**
 * Once the overlay is already parked at rest and the pointer has not moved, avoid running the full
 * geometry + settings/policy check every second; any 1 px pointer move still wakes immediately on the
 * 24 ms frame poll, and display/settings events re-arm the watch directly.
 */
export const CURSOR_WATCH_REST_GEOMETRY_MS = 15_000

function finitePoint(point: { x: number; y: number } | null): point is { x: number; y: number } {
  return point !== null && Number.isFinite(point.x) && Number.isFinite(point.y)
}

function pointsDiffer(cursor: { x: number; y: number }, previous: { x: number; y: number } | null): boolean {
  if (!finitePoint(cursor) || !finitePoint(previous)) return false
  return previous.x !== cursor.x || previous.y !== cursor.y
}

export function cursorWatchSchedule(input: {
  cursor: { x: number; y: number }
  previous: { x: number; y: number } | null
  now: number
  lastGeometryAt: number
  dwellArmed: boolean
  /** True when the overlay is already parked at rest (Hide/Island hairline, not Settings or minimized). */
  parkedAtRest?: boolean
  /** Test seam. Omitted reads METIS_PERF_CURSOR_WATCH_OFF, and only the exact value `1` is off. */
  perfOff?: boolean
}): { geometry: boolean; delayMs: number } {
  const first = input.previous === null
  const previousOk = finitePoint(input.previous)
  const cursorOk = finitePoint(input.cursor)
  const moved = pointsDiffer(input.cursor, input.previous)
  const resync = cursorOk && input.previous !== null && !previousOk
  const geometryBudgetMs = input.parkedAtRest ? CURSOR_WATCH_REST_GEOMETRY_MS : CURSOR_WATCH_FULL_TICK_MS
  const stale = input.now - input.lastGeometryAt >= geometryBudgetMs
  const fastPoll = first || moved || resync || input.dwellArmed
  const geometry = fastPoll || stale
  const perfOff = input.perfOff === true || process.env.METIS_PERF_CURSOR_WATCH_OFF === '1'
  return { geometry, delayMs: fastPoll || perfOff ? CURSOR_WATCH_INTERVAL_MS : CURSOR_WATCH_IDLE_MS }
}
/** Same 150ms intentional-hover threshold as the renderer peek. Native polling must dwell too. Right-edge band. */
export const CURSOR_REVEAL_DWELL_MS = RE_REVEAL_DWELL_MS
/** OD-23: the top-center notch zone sits under the menu bar the pointer crosses all day, so it needs a
 *  longer rest than the right-edge band before it opens the bar. */
export const TOP_CENTER_REVEAL_DWELL_MS = 250
/** Interactive Liquid-Morph Island pill: deliberate dwell before auto-expanding on hover so the user can
 *  comfortably hover the pill and click the detached satellite record button without the full bar jumping open. */
export const ISLAND_PILL_REVEAL_DWELL_MS = 1400

export function cursorRevealDwellMs(placement: OverlayPlacement, layout?: OverlayLayout): number {
  if (placement === 'right-edge') return CURSOR_REVEAL_DWELL_MS
  if (layout === 'island') return ISLAND_PILL_REVEAL_DWELL_MS
  return TOP_CENTER_REVEAL_DWELL_MS
}
/** Extra pixels around the revealed bar before we treat the pointer as gone. */
export const CURSOR_LEAVE_GRACE_PX = 8
/**
 * After cursor-watch hide, main parks Hide/Island even if the renderer never
 * calls overlayParkAfterHide. Ultron c74e389: 5s at ~(900,600) left 880×120 up.
 * Must land inside 1–2s. Do not reset this timer on every hide tick. It is a backstop, so it outlasts the
 * page's own leave (its 500 ms grace plus the 280 ms fade-out) and never cuts the fade short.
 */
export const OVERLAY_LEAVE_PARK_MS = 800
/**
 * Right edge only. A keyboard, tray or relaunch reveal of the right-edge dock opens it without the pointer
 * ever visiting it, so the OS-hover latch never arms leave → park. Once the pointer has stayed away from
 * the band and the drawer this long, main reports a leave; the page then applies its own grace and keeps
 * the dock open while a draft or notice forces it.
 */
export const RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS = RE_UNHOVERED_REVEAL_GRACE_MS

/**
 * Revealed Hide/Island + cursor outside the bar and the top-edge strip → park,
 * but only once main has SEEN the OS cursor in the strip or on the bar during
 * this reveal (`osHoverSeen`). A reveal the renderer opened on its own (forced
 * toast / typed input, Island peek mouseenter, a CDP-synthetic hover) never had
 * the OS cursor near the bar; parking it 800ms later is the "bar flashes then
 * disappears" FAIL and would close a toast the user never hovered. The renderer
 * parks those through its own leave / force-end path (overlayParkAfterHide).
 */
export function overlayWatchShouldParkOnLeave(input: {
  decision: CursorWatchDecision
  islandResting: boolean
  osHoverSeen: boolean
}): boolean {
  return input.decision === 'hide' && !input.islandResting && input.osHoverSeen
}

export type OverlayWatchAction = 'restore' | 'hover-enter' | 'stay' | 'park' | 'leave-ignored'

/**
 * One cursor-watch tick as a pure step. `osHoverSeen` is main's latch: true once
 * the OS cursor has been inside the strip or the revealed bar since the last
 * park; it is what makes leave → park legitimate. `restore` = restoreBarWidth +
 * hover-true; `hover-enter` = cancel leave + hover-true without changing bounds;
 * `park` = hover-false + schedule the OVERLAY_LEAVE_PARK_MS park.
 * `heldCursor` is where the latched pointer was on the last tick that kept the bar
 * open. A pointer still exactly there has not left: the bar collapsed (or moved)
 * out from under it, so that is a stay, not a leave.
 */
export function overlayWatchStep(input: {
  cursor: { x: number; y: number }
  restRect: Rect
  revealedRect: Rect
  islandResting: boolean
  windowVisible: boolean
  osHoverSeen: boolean
  hugStub?: boolean
  placement?: OverlayPlacement
  heldCursor?: { x: number; y: number } | null
  holdRegion?: readonly Rect[]
}): { action: OverlayWatchAction; osHoverSeen: boolean } {
  const revealed = overlayWatchTreatAsRevealed(input.islandResting, input.windowVisible)
  const measured = decideCursorWatch({
    cursor: input.cursor,
    restRect: input.restRect,
    revealedRect: input.revealedRect,
    revealed,
    placement: input.placement,
    holdRegion: input.holdRegion
  })
  const held =
    measured === 'hide' &&
    revealed &&
    input.osHoverSeen &&
    input.heldCursor != null &&
    input.heldCursor.x === input.cursor.x &&
    input.heldCursor.y === input.cursor.y
  const decision: CursorWatchDecision = held ? 'stay' : measured
  if (
    overlayWatchNeedsRestore({
      decision,
      alreadyHovering: input.osHoverSeen,
      islandResting: input.islandResting,
      windowVisible: input.windowVisible,
      hugStub: input.hugStub
    })
  ) {
    return { action: 'restore', osHoverSeen: true }
  }
  if (decision !== 'hide') {
    // Reentry through the menu-bar strip may never deliver a DOM pointer-enter. Cancel both
    // leave timers before they collapse under the pointer, without resizing a settled answer.
    if (revealed && !input.osHoverSeen) return { action: 'hover-enter', osHoverSeen: true }
    // Revealed + 'stay' means the OS cursor is in the strip or on the bar: latch it.
    return { action: 'stay', osHoverSeen: input.osHoverSeen || revealed }
  }
  if (
    !overlayWatchShouldParkOnLeave({ decision, islandResting: input.islandResting, osHoverSeen: input.osHoverSeen })
  ) {
    return { action: 'leave-ignored', osHoverSeen: input.osHoverSeen }
  }
  return { action: 'park', osHoverSeen: false }
}

export function pointInRect(point: { x: number; y: number }, rect: Rect): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height
}

export function inflateRect(rect: Rect, pad: number): Rect {
  return {
    x: rect.x - pad,
    y: rect.y - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2
  }
}

/**
 * Resting: cursor in the reveal zone (top-center notch area, or the right-edge band) → reveal.
 * Revealed: stay if the cursor is still in that zone OR the inflated bar.
 * Hide only when it is in neither. macOS clamps the bar to workArea.y (~39);
 * a cursor on the top edge (Y≈12) must not oscillate hide/reveal.
 * `holdRegion` (right edge, already grown by the grace) replaces both while revealed: it is the authority's
 * holdRegion, which contains the band and the open rect widened to the edge.
 */
export function decideCursorWatch(input: {
  cursor: { x: number; y: number }
  restRect: Rect
  revealedRect: Rect
  revealed: boolean
  gracePx?: number
  placement?: OverlayPlacement
  holdRegion?: readonly Rect[]
}): CursorWatchDecision {
  const restRect = input.placement === 'right-edge' ? input.restRect : clampHoverRestRect(input.restRect)
  if (!input.revealed) {
    return pointInRect(input.cursor, restRect) ? 'reveal' : 'stay'
  }
  if (input.holdRegion) return pointInRegion(input.cursor, input.holdRegion) ? 'stay' : 'hide'
  const leave = inflateRect(input.revealedRect, input.gracePx ?? CURSOR_LEAVE_GRACE_PX)
  if (pointInRect(input.cursor, restRect) || pointInRect(input.cursor, leave)) return 'stay'
  return 'hide'
}

/** Darwin + Windows top-edge only. Linux is WRONG_WORKER for the live Mac island. */
export function shouldWatchOverlayCursor(
  platform: NodeJS.Platform,
  onboardingDone: boolean,
  layout: OverlayLayout
): boolean {
  if (!onboardingDone) return false
  if (!overlayUsesHover(layout)) return false
  return platform === 'darwin' || platform === 'win32'
}
