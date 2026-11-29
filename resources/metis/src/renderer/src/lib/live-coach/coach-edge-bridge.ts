import {
  COACH_EDGE_OFF,
  COACH_EDGE_QUIET,
  coachActionNotice,
  isCoachEdgeAction,
  type CoachEdgeAction,
  type CoachEdgeRecapPayload,
  type CoachEdgeView
} from '@shared/coach-edge'
import type { LiveCoachApi } from './use-live-coach'
import type { CoachBriefApi } from './use-coach-brief'

/** The plain-data view of the coach the edge window draws. Functions stay in the overlay. */
export function coachEdgeView(input: {
  coach: LiveCoachApi
  brief: CoachBriefApi
  listening: boolean
  stopping: boolean
  contentProtection: boolean
}): CoachEdgeView {
  const { coach, brief } = input
  return {
    enabled: true,
    contentProtection: input.contentProtection,
    listening: input.listening,
    stopping: input.stopping,
    state: coach.state,
    userPaused: coach.userPaused,
    consentNeeded: coach.consentNeeded,
    aiReady: coach.aiReady ?? null,
    harness: coach.harness === true,
    actionNotice: coachActionNotice(coach.actionNotice),
    brief: { shown: brief.shown, loading: brief.loading, result: brief.result, intel: brief.intel }
  }
}

/** What the view looks like when the coach is off. Published once, on the switch going off. */
export const coachEdgeOff = (): typeof COACH_EDGE_OFF => COACH_EDGE_OFF

/** The right-edge sentence while the switch is off. Not a live view. */
export const coachEdgeQuiet = (): typeof COACH_EDGE_QUIET => COACH_EDGE_QUIET

/** The pre-meeting recap while the live coach stays off. Not a live view. */
export function coachEdgeRecap(brief: CoachBriefApi): CoachEdgeRecapPayload {
  return {
    enabled: false,
    recap: true,
    brief: { shown: brief.shown, loading: brief.loading, result: brief.result, intel: brief.intel ?? null }
  }
}

export interface CoachEdgeHandlers {
  coach: Pick<LiveCoachApi, 'done' | 'notUseful' | 'togglePause' | 'answerConsent' | 'confirmAction' | 'setHold'>
  brief: Pick<CoachBriefApi, 'open' | 'close' | 'refresh'>
  hideIt(): void
}

/** One tap from the edge window. Unknown taps do nothing. */
export function applyCoachEdgeAction(action: unknown, h: CoachEdgeHandlers): void {
  if (!isCoachEdgeAction(action)) return
  const run: Record<CoachEdgeAction, () => void> = {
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
    'hover-resume': () => h.coach.setHold?.(false)
  }
  run[action]()
}
