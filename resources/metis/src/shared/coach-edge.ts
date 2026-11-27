/**
 * The Métis Coach lives in its own window on the display's right edge. The overlay window keeps the chat at top
 * center. While the switch is off, that same window shows one quiet sentence and does not listen. A live view is a
 * different payload: the coach engine runs where the transcript is (the overlay's renderer) and publishes what the
 * panel shows; the edge window renders it and sends the person's taps back. This module is the contract between the two.
 */
import type { BriefResult } from './live-coach/brief'
import type { IntelBrief } from './live-coach/company-intel'
import type { CoachState } from './live-coach/engine'
import { RIGHT_EDGE_CARD_WIDTH, type Rect } from './right-edge-geometry'

export const COACH_EDGE_IPC = 'coach-edge'
/** Main to the edge window: the latest published view. */
export const COACH_EDGE_STATE = 'coach-edge:state'
/** Main to the overlay window: a tap made in the edge window. */
export const COACH_EDGE_ACT = 'coach-edge:act'

/** The taps the edge window may send back. Anything else is dropped in main. */
export const COACH_EDGE_ACTIONS = [
  'done',
  'not-useful',
  'toggle-pause',
  'consent-accept',
  'consent-refuse',
  'brief-open',
  'brief-close',
  'brief-refresh',
  'cue-action',
  'hide-it',
  'hover-pause',
  'hover-resume'
] as const
export type CoachEdgeAction = (typeof COACH_EDGE_ACTIONS)[number]

export const isCoachEdgeAction = (value: unknown): value is CoachEdgeAction =>
  typeof value === 'string' && (COACH_EDGE_ACTIONS as readonly string[]).includes(value)

/** Everything the panel needs, as plain data. Nothing here is a function. */
export interface CoachEdgeView {
  /** The person's switch and the organisation's switch both allow the coach. A live view is published only when this is true. */
  enabled: boolean
  contentProtection: boolean
  listening: boolean
  stopping: boolean
  state: CoachState
  userPaused: boolean
  consentNeeded: boolean
  aiReady: boolean | null
  harness: boolean
  /** Set while a suggested action is waiting on confirm, or after that confirm failed. Anything else is absent. */
  actionNotice?: CoachActionNotice
  brief: { shown: boolean; loading: boolean; result: BriefResult | null; intel?: IntelBrief | null }
}

export type CoachActionNotice = 'asking' | 'failed' | null

/** Only the two notices the panel knows. A bad value from the other window shows nothing. */
export function coachActionNotice(value: unknown): CoachActionNotice {
  return value === 'asking' || value === 'failed' ? value : null
}

/** Close the edge window. This is not the quiet panel. */
export const COACH_EDGE_OFF = { enabled: false } as const

/**
 * The right-edge panel while the switch is off. Not a live view: no listening, no model, no taps.
 * The sentence is the only thing the window draws.
 */
export const COACH_EDGE_QUIET = { enabled: false, quiet: true } as const
export type CoachEdgePayload = CoachEdgeView | typeof COACH_EDGE_OFF | typeof COACH_EDGE_QUIET

/** A payload counts as live only with an explicit yes. Anything malformed, including the quiet panel, is not live. */
export function isCoachEdgeLive(payload: unknown): payload is CoachEdgeView {
  return typeof payload === 'object' && payload !== null && (payload as { enabled?: unknown }).enabled === true
}

/** The quiet panel is the off switch plus an explicit quiet flag. A live view is never this. */
export function isCoachEdgeQuiet(payload: unknown): payload is typeof COACH_EDGE_QUIET {
  if (typeof payload !== 'object' || payload === null) return false
  const row = payload as { enabled?: unknown; quiet?: unknown }
  return row.enabled === false && row.quiet === true
}

/** The pre-meeting recap. Not a live coach: the switch can stay off. The brief is the only content. */
export interface CoachEdgeRecapPayload {
  enabled: false
  recap: true
  brief: CoachEdgeView['brief']
}

export function isCoachEdgeRecap(payload: unknown): payload is CoachEdgeRecapPayload {
  if (typeof payload !== 'object' || payload === null) return false
  const row = payload as { enabled?: unknown; recap?: unknown; brief?: { shown?: unknown } }
  return row.enabled === false && row.recap === true && typeof row.brief === 'object' && row.brief !== null
}

/** Open card width, the same 344 px card the right edge already uses. */
export const COACH_OPEN_WIDTH = RIGHT_EDGE_CARD_WIDTH
export const COACH_MIN_OPEN_HEIGHT = 136
export const COACH_MAX_OPEN_HEIGHT = 460
export const COACH_DEFAULT_OPEN_HEIGHT = 320

/** How long a hover stays open after the pointer leaves, so the window can grow under it. */
export const COACH_HOVER_GRACE_MS = 400

/** How long the window stays expanded on its first open, so the waiting line is readable before it collapses. */
export const COACH_FIRST_OPEN_MS = 6000

/** A cue the panel is actually showing. Same rule as `visibleCue`: off, quiet, and paused hide it. */
const coachEdgeCueShown = (view: CoachEdgeView): boolean =>
  view.state.status === 'on' && view.state.arbiter.visible !== null

/** The edge window shows itself once when the coach first goes live, and again when consent is answered. */
export function coachRevealTrigger(prev: CoachEdgeView | null, next: CoachEdgeView | null): boolean {
  if (!next?.enabled) return false
  if (!prev?.enabled) return true
  return prev.consentNeeded && !next.consentNeeded
}

/**
 * What keeps the edge open for the scripted-meeting harness. A visible cue, a pre-call brief, or a live consent
 * question opens it. A first reveal with no cue does not open an empty column. Hover still holds it.
 * The window itself animates through `coach-edge-machine`.
 */
export function coachEdgeWantsOpen(view: CoachEdgeView | null, hoverOpen: boolean, _reveal = false): boolean {
  if (hoverOpen) return true
  if (view?.enabled !== true) return false
  if (view.consentNeeded && view.listening && !view.stopping) return true
  if (view.brief.shown && !view.listening && !view.stopping) return true
  if (coachEdgeCueShown(view)) return true
  return false
}

/**
 * The coach window is its own surface, stuck to the display's right edge for the full work-area height.
 * It is not a badge beside the top bar. `open` and `heightPx` stay so a cue can ask the window to show;
 * they do not pull the panel up next to the bar or inset it from the edge.
 */
export function coachEdgeRect(workArea: Rect, _open = false, _heightPx?: number): Rect {
  const width = Math.max(0, Math.min(COACH_OPEN_WIDTH, Math.max(0, workArea.width)))
  const height = Math.max(0, workArea.height)
  let x = workArea.x + workArea.width - width
  if (x < workArea.x) x = workArea.x
  const fittedW = Math.min(width, Math.max(0, workArea.x + workArea.width - x))
  return { x, y: workArea.y, width: fittedW, height }
}

/** The next open height to send, or null when the raw size is unusable or moved by less than 8 px. */
export function coachEdgeContentHeight(rawPx: number, previousRawPx: number | null): number | null {
  if (!Number.isFinite(rawPx) || rawPx <= 0) return null
  if (previousRawPx !== null && Math.abs(rawPx - previousRawPx) < 8) return null
  const ceiled = Math.ceil(rawPx / 8) * 8
  return Math.min(COACH_MAX_OPEN_HEIGHT, Math.max(COACH_MIN_OPEN_HEIGHT, ceiled))
}
