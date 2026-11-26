/**
 * The Métis Coach lives in its own window on the display's right edge. The overlay window keeps the chat at top
 * center. The coach engine runs where the transcript is (the overlay's renderer) and publishes what the panel shows;
 * the edge window renders it and sends the person's taps back. This module is the contract between the two.
 */
import type { BriefResult } from './live-coach/brief'
import type { IntelBrief } from './live-coach/company-intel'
import type { CoachState } from './live-coach/engine'
import { anchorY, legacyDrawerRect, restRect, type Rect } from './right-edge-geometry'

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
  'hide-it'
] as const
export type CoachEdgeAction = (typeof COACH_EDGE_ACTIONS)[number]

export const isCoachEdgeAction = (value: unknown): value is CoachEdgeAction =>
  typeof value === 'string' && (COACH_EDGE_ACTIONS as readonly string[]).includes(value)

/** Everything the panel needs, as plain data. Nothing here is a function. */
export interface CoachEdgeView {
  /** The person's switch and the organisation's switch both allow the coach. False means no window at all. */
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

/** The one view that means "show nothing": a coach that is off has no window, no panel and no state. */
export const COACH_EDGE_OFF = { enabled: false } as const
export type CoachEdgePayload = CoachEdgeView | typeof COACH_EDGE_OFF

/** A payload counts as live only with an explicit yes. Anything malformed is off. */
export function isCoachEdgeLive(payload: unknown): payload is CoachEdgeView {
  return typeof payload === 'object' && payload !== null && (payload as { enabled?: unknown }).enabled === true
}

/** Shut handle is 24 by 72 and flush with the display edge. The open drawer keeps that edge. */
export function coachEdgeRect(workArea: Rect, open: boolean): Rect {
  const anchor = anchorY(workArea)
  if (!open) return restRect('handle', workArea, anchor)
  const drawer = legacyDrawerRect(workArea, anchor)
  const edge = workArea.x + workArea.width
  return { ...drawer, x: edge - drawer.width }
}

/** How long a hover stays open after the pointer leaves, so the window can grow under it. */
export const COACH_HOVER_GRACE_MS = 400

export interface CoachHoverState {
  hovering: boolean
  open: boolean
  grace: boolean
}

export function initialCoachHover(): CoachHoverState {
  return { hovering: false, open: false, grace: false }
}

export type CoachHoverEvent = { type: 'enter' } | { type: 'leave' } | { type: 'grace-elapsed' }

/** Leave does not shut at once. The resize that follows enter would otherwise look like the pointer left. */
export function reduceCoachHover(state: CoachHoverState, event: CoachHoverEvent): CoachHoverState {
  switch (event.type) {
    case 'enter':
      return { hovering: true, open: true, grace: false }
    case 'leave':
      return { hovering: false, open: state.open, grace: state.open }
    case 'grace-elapsed':
      return state.hovering ? { ...state, grace: false, open: true } : { ...state, grace: false, open: false }
  }
}

/** How long the window stays expanded on its first open, so the waiting line is readable before it collapses to the tab. */
export const COACH_FIRST_OPEN_MS = 6000

/** The edge window shows itself expanded once when the coach first goes live and again when consent is accepted. */
export function coachRevealTrigger(prev: CoachEdgeView | null, next: CoachEdgeView | null): boolean {
  if (!next || !next.enabled) return false
  if (!prev) return true
  return prev.consentNeeded && !next.consentNeeded
}

/** A live consent question opens the edge by itself, so the gate is never hidden behind a closed handle. */
export const coachEdgeWantsOpen = (view: CoachEdgeView | null, hoverOpen: boolean, reveal = false): boolean =>
  hoverOpen || (view?.enabled === true && (reveal || (view.consentNeeded && view.listening && !view.stopping)))
