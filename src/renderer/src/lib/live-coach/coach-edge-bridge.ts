import {
  COACH_EDGE_OFF,
  coachActionNotice,
  isCoachEdgeAction,
  type CoachEdgeActionToken,
  type CoachEdgePrepState,
  type CoachEdgeView
} from '@shared/coach-edge'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import type { LiveCoachApi } from './use-live-coach'
import type { CoachBriefApi } from './use-coach-brief'

/** The plain-data view of the coach the edge window draws. Functions stay in the overlay. */
export function coachEdgeView(input: {
  coach: LiveCoachApi
  brief: CoachBriefApi
  listening: boolean
  stopping: boolean
  contentProtection: boolean
  shareLocked?: boolean
  context?: CoachMeetingContext | null
  prep?: CoachEdgePrepState | null
  openTool?: 'prep' | 'demo' | null
  openToolSeq?: number
  openToolCompany?: string | null
  scratchpad?: CoachEdgeView['scratchpad']
}): CoachEdgeView {
  const { coach, brief } = input
  return {
    enabled: true,
    contentProtection: input.contentProtection,
    ...(input.shareLocked ? { shareLocked: true } : {}),
    listening: input.listening,
    stopping: input.stopping,
    state: coach.state,
    userPaused: coach.userPaused,
    consentNeeded: coach.consentNeeded,
    ...(coach.consentRefused ? { consentRefused: true } : {}),
    aiReady: coach.aiReady ?? null,
    harness: coach.harness === true,
    actionNotice: coachActionNotice(coach.actionNotice),
    brief: { shown: brief.shown, loading: brief.loading, result: brief.result, intel: brief.intel },
    context: input.context ?? null,
    reflex: coach.reflex ?? null,
    ...(coach.nothingNew ? { nothingNew: true } : {}),
    ...(input.prep ? { prep: input.prep } : {}),
    ...(input.scratchpad?.notes.length ? { scratchpad: input.scratchpad } : {}),
    ...(input.openTool ? { openTool: input.openTool } : {}),
    ...(input.openToolSeq !== undefined ? { openToolSeq: input.openToolSeq } : {}),
    ...(input.openToolCompany ? { openToolCompany: input.openToolCompany } : {})
  }
}

/** What the view looks like when the coach is off. Published once, on the switch going off. */
export const coachEdgeOff = (): typeof COACH_EDGE_OFF => COACH_EDGE_OFF

export interface CoachEdgeDeeperPayload {
  say: string
  chip?: string
  citation?: string
  why?: string
}

export interface CoachEdgeHandlers {
  coach: Pick<
    LiveCoachApi,
    'done' | 'notUseful' | 'togglePause' | 'answerConsent' | 'confirmAction' | 'setHold' | 'nudgeNow' | 'setGoal'
  >
  brief: Pick<CoachBriefApi, 'open' | 'close' | 'refresh'>
  hideIt(): void
  askDeeper?(payload?: CoachEdgeDeeperPayload): void
  prepCompany?(company: string, seq?: number): void
  prepEnableMedia?(): void
  prepClear?(): void
  noteAdd?(text: string): void
  noteRemove?(index: number): void
}

/** One tap from the edge window. Unknown taps do nothing. */
export function applyCoachEdgeAction(action: unknown, h: CoachEdgeHandlers): void {
  if (!isCoachEdgeAction(action)) return
  if (typeof action === 'object') {
    if (action.type === 'prep-company') {
      h.prepCompany?.(action.company.trim(), action.seq)
      return
    }
    if (action.type === 'ask-deeper') {
      h.askDeeper?.({
        say: action.say.trim(),
        ...(action.chip ? { chip: action.chip } : {}),
        ...(action.citation ? { citation: action.citation } : {}),
        ...(action.why ? { why: action.why } : {})
      })
      return
    }
    if (action.type === 'goal') h.coach.setGoal?.(action.goal)
    if (action.type === 'note-add') h.noteAdd?.(action.text)
    if (action.type === 'note-remove') h.noteRemove?.(action.index)
    return
  }
  const run: Record<CoachEdgeActionToken, () => void> = {
    done: () => h.coach.done(),
    'not-useful': () => h.coach.notUseful(),
    'toggle-pause': () => h.coach.togglePause(),
    'consent-accept': () => h.coach.answerConsent(true),
    'consent-refuse': () => h.coach.answerConsent(false),
    'brief-open': () => h.brief.open(),
    'brief-close': () => h.brief.close(),
    'brief-refresh': () => h.brief.refresh(),
    // The person's click on a suggested action. The push it starts asks again in main before anything is written.
    'cue-action': () => h.coach.confirmAction?.(),
    'hide-it': () => h.hideIt(),
    'hover-pause': () => h.coach.setHold?.(true),
    'hover-resume': () => h.coach.setHold?.(false),
    'nudge-now': () => h.coach.nudgeNow?.(),
    'ask-deeper': () => h.askDeeper?.(),
    'prep-enable-media': () => h.prepEnableMedia?.(),
    'prep-clear': () => h.prepClear?.()
  }
  run[action]()
}
