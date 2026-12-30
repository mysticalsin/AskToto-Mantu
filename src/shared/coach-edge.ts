/**
 * The Métis Coach lives in its own window on the display's right edge. The overlay window keeps the chat at top
 * center. The coach engine runs where the transcript is (the overlay's renderer) and publishes what the panel shows;
 * the edge window renders it and sends the person's taps back. This module is the contract between the two.
 */
import { NOTE_MAX } from './meeting-marks'
import type { BriefResult } from './live-coach/brief'
import type { IntelBrief } from './live-coach/company-intel'
import type { CoachState } from './live-coach/engine'
import type { CoachMeetingContext } from './live-coach/meeting-context'
import type { LiveReflex } from './live-coach/reflex'
import { anchorY, cardTop, restRect, type Rect } from './right-edge-geometry'

export const COACH_EDGE_IPC = 'coach-edge'
/** Main to the edge window: the latest published view. */
export const COACH_EDGE_STATE = 'coach-edge:state'
/** Main to the overlay window: a tap made in the edge window. */
export const COACH_EDGE_ACT = 'coach-edge:act'
/** Main-process internal signal to sync capture protection and Private/Visible badge on the live coach edge window. */
export const COACH_EDGE_SYNC_CP_EVENT = 'metis:coach-edge-sync-cp'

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
  'hover-resume',
  'nudge-now',
  'ask-deeper',
  'prep-enable-media',
  'prep-clear'
] as const
export type CoachEdgeActionToken = (typeof COACH_EDGE_ACTIONS)[number]
export type CoachEdgePrepAction = { type: 'prep-company'; company: string; seq?: number }
export type CoachEdgeAskDeeperAction = {
  type: 'ask-deeper'
  say: string
  chip?: string
  citation?: string
  why?: string
}
/** The goal typed on the consent card, on its way to the overlay where the engine runs. */
export type CoachEdgeGoalAction = { type: 'goal'; goal: string }
/** A tap on the scratchpad. The overlay owns the notes; this window only draws them. */
export type CoachEdgeNoteAction = { type: 'note-add'; text: string } | { type: 'note-remove'; index: number }
export type CoachEdgeAction =
  | CoachEdgeNoteAction
  | CoachEdgeActionToken
  | CoachEdgePrepAction
  | CoachEdgeAskDeeperAction
  | CoachEdgeGoalAction

const isCleanOptionalText = (value: unknown, maxLen: number): boolean =>
  value === undefined || (typeof value === 'string' && value.length <= maxLen && !/[\x00-\x1f]/.test(value))

export const isCoachEdgeAction = (value: unknown): value is CoachEdgeAction => {
  if (typeof value === 'string') return (COACH_EDGE_ACTIONS as readonly string[]).includes(value)
  if (typeof value === 'object' && value !== null) {
    const rec = value as {
      type?: unknown
      company?: unknown
      seq?: unknown
      say?: unknown
      chip?: unknown
      citation?: unknown
      why?: unknown
      goal?: unknown
      text?: unknown
      index?: unknown
    }
    if (rec.type === 'note-add')
      return typeof rec.text === 'string' && rec.text !== '' && isCleanOptionalText(rec.text, NOTE_MAX)
    if (rec.type === 'note-remove') return Number.isInteger(rec.index) && (rec.index as number) >= 0
    if (rec.type === 'goal') return typeof rec.goal === 'string' && isCleanOptionalText(rec.goal, 160)
    if (rec.type === 'prep-company' && typeof rec.company === 'string') {
      const trimmed = rec.company.trim()
      const seqValid =
        rec.seq === undefined || (typeof rec.seq === 'number' && Number.isInteger(rec.seq) && rec.seq >= 0)
      return seqValid && trimmed.length >= 2 && trimmed.length <= 80 && !/[\r\n\t\x00-\x1f]/.test(trimmed)
    }
    if (rec.type === 'ask-deeper' && typeof rec.say === 'string') {
      const trimmed = rec.say.trim()
      return (
        trimmed.length >= 1 &&
        trimmed.length <= 500 &&
        !/[\x00-\x1f]/.test(trimmed) &&
        isCleanOptionalText(rec.chip, 80) &&
        isCleanOptionalText(rec.citation, 200) &&
        isCleanOptionalText(rec.why, 500)
      )
    }
  }
  return false
}

export interface CoachEdgePrepState {
  company: string
  phase: 'idle' | 'loading' | 'ready' | 'empty' | 'off' | 'error'
  brief: IntelBrief | null
  /** With 'empty': the sources that could not be reached. */
  failed?: string[]
  /** With 'empty': no source could be asked. */
  unasked?: boolean
  seq?: number
}

/** Everything the panel needs, as plain data. Nothing here is a function. */
export interface CoachEdgeView {
  /** The person's switch and the organisation's switch both allow the coach. False means no window at all. */
  enabled: boolean
  contentProtection: boolean
  /** The company has locked screen-share protection, so the panel offers no Hide it. */
  shareLocked?: boolean
  listening: boolean
  stopping: boolean
  state: CoachState
  userPaused: boolean
  consentNeeded: boolean
  /** True while a call is live and the person declined live coach for this call (so Coach can offer a turn-on action). */
  consentRefused?: boolean
  aiReady: boolean | null
  harness: boolean
  /** Set while a suggested action is waiting on confirm, or after that confirm failed. Anything else is absent. */
  actionNotice?: CoachActionNotice
  brief: { shown: boolean; loading: boolean; result: BriefResult | null; intel?: IntelBrief | null }
  /** Account context the overlay already asked for. Null until that answer arrives. */
  context: CoachMeetingContext | null
  /** Sub-second local reflex pulse while the model prepares a cue. */
  reflex?: LiveReflex | null
  /** The notes of the running meeting, or those waiting for the next one. Absent when there are none. */
  scratchpad?: { notes: readonly string[]; saved: boolean }
  /** Coach now found nothing worth saying. */
  nothingNew?: boolean
  /** Coach-only on-demand company prep dossier published from the overlay's company-intel bridge. */
  prep?: CoachEdgePrepState | null
  /** Requested Coach-side tool drawer ('prep' or 'demo') opened from the right edge. */
  openTool?: 'prep' | 'demo' | null
  openToolSeq?: number
  openToolCompany?: string | null
  /** Monotonic counter bumped when the overlay explicitly opens the edge window (e.g. from ExternalPreBriefPopup). */
  openRequestSeq?: number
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

/** Open card width sized for single-row actions and comfortable two-line headlines. */
export const COACH_OPEN_WIDTH = 420
export const COACH_MIN_OPEN_HEIGHT = 136
export const COACH_MAX_OPEN_HEIGHT = 960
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
 * question opens it. The first reveal opens only while that call is still live, so ending the meeting closes it.
 * Hover still holds it. The window itself animates through `coach-edge-machine`.
 */
export function coachEdgeWantsOpen(view: CoachEdgeView | null, hoverOpen: boolean, reveal = false): boolean {
  if (hoverOpen) return true
  if (view?.enabled !== true) return false
  if (view.consentNeeded && view.listening && !view.stopping) return true
  if (view.brief.shown && !view.listening && !view.stopping) return true
  if ((view.openTool === 'prep' || view.openTool === 'demo') && !view.listening && !view.stopping) return true
  if (coachEdgeCueShown(view)) return true
  return reveal && view.listening && !view.stopping
}

const finiteHeight = (heightPx: number | undefined): number =>
  typeof heightPx === 'number' && Number.isFinite(heightPx) ? heightPx : COACH_DEFAULT_OPEN_HEIGHT

/**
 * Shut handle is 24 by 72 and flush with the display edge. Open is a compact card: 12 px in from the right,
 * height ceiled to 8 px and clamped so the window stays inside the work area.
 */
export function coachEdgeRect(workArea: Rect, open: boolean, heightPx?: number): Rect {
  const anchor = anchorY(workArea)
  if (!open) return restRect('handle', workArea, anchor)
  const width = Math.max(0, Math.min(COACH_OPEN_WIDTH, Math.max(0, workArea.width - 24)))
  const limit = Math.max(0, Math.min(COACH_MAX_OPEN_HEIGHT, workArea.height - 48))
  const ceiled = Math.ceil(finiteHeight(heightPx) / 8) * 8
  const height = Math.min(Math.max(ceiled, Math.min(COACH_MIN_OPEN_HEIGHT, limit)), limit)
  let x = workArea.x + workArea.width - 12 - width
  if (x < workArea.x) x = workArea.x
  const fittedW = Math.min(width, Math.max(0, workArea.x + workArea.width - x))
  const yRaw = cardTop(workArea, anchor, height)
  const bottom = workArea.y + workArea.height - height
  const y = Math.min(Math.max(yRaw, workArea.y), Math.max(workArea.y, bottom))
  return { x, y, width: fittedW, height }
}

/** The next open height to send, or null when the raw size is unusable or moved by less than 8 px. */
export function coachEdgeContentHeight(rawPx: number, previousRawPx: number | null): number | null {
  if (!Number.isFinite(rawPx) || rawPx <= 0) return null
  if (previousRawPx !== null && Math.abs(rawPx - previousRawPx) < 8) return null
  const ceiled = Math.ceil(rawPx / 8) * 8
  return Math.min(COACH_MAX_OPEN_HEIGHT, Math.max(COACH_MIN_OPEN_HEIGHT, ceiled))
}
