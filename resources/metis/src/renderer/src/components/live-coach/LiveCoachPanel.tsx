import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { CoachCaptures } from './CoachCaptures'
import { CoachChecklist } from './CoachChecklist'
import { TalkBar } from './TalkBar'

/**
 * Talk time, the checklist and what was captured. The dock variant sits in the overlay column on the right edge.
 * Once a model check was tried and cannot run, it says so: the dashes in the checklist are not "nothing was said".
 */
export function LiveCoachPanel({ state }: { variant: 'dock'; state: CoachState }): JSX.Element {
  return (
    <div data-live-coach-panel className="no-drag flex flex-col gap-4 rounded-[14px] bg-white/[0.04] px-4 py-3.5">
      <TalkBar youShare={state.youShare} idle={state.status === 'on'} />
      <CoachChecklist checklist={state.checklist} />
      {state.modelAttempted && !state.modelAvailable && (
        <p data-live-coach-model-off className="text-[12px] text-[color:var(--color-ink-2)]">
          {LIVE_COACH_COPY.modelOff}
        </p>
      )}
      <CoachCaptures captures={state.captures} />
    </div>
  )
}
