/**
 * Right-edge coach panel geometry and fold rules.
 *
 * Spring timings below are the codenotch NotchMotion values, used as-is.
 * Copyright (c) 2026 Vinz. MIT License.
 * https://github.com/mysticalsin/codenotch
 *
 * The side outline is adapted from that project's SideNotchShape, same licence.
 * Hover grace, the 6 s peek, and the fixed window are reimplemented from the
 * panel idea. Polyglot's own code is not copied.
 */

export const COACH_EDGE_GRACE_MS = 450
export const COACH_PEEK_FOLD_MS = 6000
export const COACH_STRIP_WIDTH = 22
export const COACH_STRIP_HEIGHT = 320
export const COACH_PANEL_WIDTH = 420
export const COACH_PANEL_HEIGHT = 640
export const COACH_PANEL_MAX_HEIGHT = 720
/** Space under the top bar, in the same DIP space as the bar. Scale does not shrink it. */
export const COACH_BAR_GAP = 12
/** Space left above the bottom of the display. The panel fills the rest. */
export const COACH_BOTTOM_MARGIN = 20
export const COACH_CURL = 39
export const COACH_CORNER = 30
/** Fallback when a forwarded mouse leave never arrives. */
export const COACH_POINTER_POLL_MS = 300

/**
 * codenotch NotchMotion, MIT, Copyright (c) 2026 Vinz.
 * Response is in seconds. Reduce Motion is a short opacity fade.
 */
export const COACH_MOTION = {
  unfold: { response: 0.42, damping: 0.78 },
  contents: { response: 0.36, damping: 0.82 },
  staggerMs: 45,
  staggerCapMs: 180,
  crossfade: 0.16,
  merge: 0.2,
  reduceMotion: 0.12
} as const

export type CoachPhase = 'off' | 'strip' | 'open' | 'pinned' | 'peek'

export interface CoachEdgeState {
  enabled: boolean
  phase: CoachPhase
  pointer: boolean
  leaveAt: number | null
  peekAt: number | null
}

export type CoachEdgeEvent =
  | { type: 'toggle' }
  | { type: 'enable' }
  | { type: 'disable' }
  | { type: 'onboarding' }
  | { type: 'enter' }
  | { type: 'leave'; at: number }
  | { type: 'tick'; at: number }
  | { type: 'pin' }
  | { type: 'unpin' }
  | { type: 'dismiss' }
  | { type: 'peek'; at: number }

export const initialCoachEdge: CoachEdgeState = {
  enabled: false,
  phase: 'off',
  pointer: false,
  leaveAt: null,
  peekAt: null
}

export function coachPanelOpen(state: CoachEdgeState): boolean {
  return state.phase === 'open' || state.phase === 'pinned' || state.phase === 'peek'
}

export function reduceCoachEdge(
  state: CoachEdgeState,
  event: CoachEdgeEvent,
  grace = COACH_EDGE_GRACE_MS,
  peekFold = COACH_PEEK_FOLD_MS
): CoachEdgeState {
  if (event.type === 'onboarding' || event.type === 'disable') return { ...initialCoachEdge }
  if (event.type === 'toggle') {
    return state.enabled
      ? { ...initialCoachEdge }
      : { enabled: true, phase: 'strip', pointer: false, leaveAt: null, peekAt: null }
  }
  if (event.type === 'enable') {
    return state.enabled ? state : { ...state, enabled: true, phase: 'strip' }
  }
  if (!state.enabled) return state
  if (event.type === 'pin') return { ...state, phase: 'pinned', leaveAt: null, peekAt: null }
  if (event.type === 'unpin') {
    return { ...state, phase: state.pointer ? 'open' : 'strip', leaveAt: null, peekAt: null }
  }
  if (event.type === 'dismiss') {
    return { ...state, phase: 'strip', pointer: false, leaveAt: null, peekAt: null }
  }
  if (event.type === 'enter') {
    return {
      ...state,
      pointer: true,
      leaveAt: null,
      peekAt: null,
      phase: state.phase === 'pinned' ? 'pinned' : 'open'
    }
  }
  if (event.type === 'leave') {
    if (state.phase === 'pinned') return { ...state, pointer: false }
    return { ...state, pointer: false, leaveAt: event.at }
  }
  if (event.type === 'peek') {
    if (state.phase === 'pinned') return state
    return { ...state, phase: 'peek', peekAt: event.at, leaveAt: null }
  }
  if (event.type === 'tick') {
    if (state.phase === 'pinned' || state.pointer) return state
    if (state.leaveAt !== null && event.at - state.leaveAt >= grace) {
      return { ...state, phase: 'strip', leaveAt: null }
    }
    if (state.phase === 'peek' && state.peekAt !== null && event.at - state.peekAt >= peekFold) {
      return { ...state, phase: 'strip', peekAt: null }
    }
  }
  return state
}

export interface DisplayRect {
  x: number
  y: number
  width: number
  height: number
}

export interface CoachBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * One fixed window, large enough for the open card. The card animates inside it.
 * The top edge stays put. Growth is leftward and downward.
 * Hidden mode uses the same window.
 */
export function coachWindowBounds(display: DisplayRect, _phase: CoachPhase = 'open', barBottom?: number): CoachBounds {
  const width = COACH_PANEL_WIDTH
  const y = barBottom == null ? display.y + Math.round(display.height * 0.12) : barBottom + COACH_BAR_GAP
  const room = display.y + display.height - y - COACH_BOTTOM_MARGIN
  const height = Math.max(320, room)
  return { x: display.x + display.width - width, y, width, height }
}

export function rectsOverlap(a: CoachBounds, b: CoachBounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/** The visible card inside the fixed window. Collapsed is a strip on the right. */
export function coachCardSize(phase: CoachPhase): { width: number; height: number } {
  if (phase === 'off') return { width: 0, height: 0 }
  if (phase === 'strip') return { width: COACH_STRIP_WIDTH, height: COACH_STRIP_HEIGHT }
  return { width: COACH_PANEL_WIDTH, height: COACH_PANEL_HEIGHT }
}

export function coachVisibleWhenHidden(): boolean {
  return true
}

export function coachMotion(reduceMotion: boolean): 'opacity' | 'spring' {
  return reduceMotion ? 'opacity' : 'spring'
}

/**
 * Right-edge outline with concave shoulders.
 * Adapted from codenotch SideNotchShape (MIT, Copyright (c) 2026 Vinz).
 */
export function sideNotchPath(
  width: number,
  height: number,
  curlRadius = COACH_CURL,
  cornerRadius = COACH_CORNER
): string {
  const wanted = Math.max(0, Math.min(cornerRadius, width / 2))
  const curl = Math.max(0, Math.min(curlRadius, height / 2, width - wanted))
  const corner = Math.max(0, Math.min(wanted, (height - 2 * curl) / 2))
  const top = curl
  const bot = height - curl
  return [
    `M ${width} 0`,
    `A ${curl} ${curl} 0 0 1 ${width - curl} ${top}`,
    `L ${corner} ${top}`,
    `A ${corner} ${corner} 0 0 0 0 ${top + corner}`,
    `L 0 ${bot - corner}`,
    `A ${corner} ${corner} 0 0 0 ${corner} ${bot}`,
    `L ${width - curl} ${bot}`,
    `A ${curl} ${curl} 0 0 1 ${width} ${height}`,
    'Z'
  ].join(' ')
}
