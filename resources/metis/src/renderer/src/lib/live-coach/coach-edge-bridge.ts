import { COACH_EDGE_OFF, isCoachEdgeAction, type CoachEdgeAction, type CoachEdgeView } from '@shared/coach-edge'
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
    brief: { shown: brief.shown, loading: brief.loading, result: brief.result }
  }
}

/** What the view looks like when the coach is off. Published once, on the switch going off. */
export const coachEdgeOff = (): typeof COACH_EDGE_OFF => COACH_EDGE_OFF

export interface CoachEdgeHandlers {
  coach: Pick<LiveCoachApi, 'done' | 'notUseful' | 'togglePause' | 'answerConsent'>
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
    'hide-it': () => h.hideIt()
  }
  run[action]()
}
