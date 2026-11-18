import type { CoachState } from '@shared/live-coach/engine'
import { CoachCaptures } from './CoachCaptures'
import { CoachChecklist } from './CoachChecklist'
import { TalkBar } from './TalkBar'

/** Talk time, the checklist and what was captured. The dock variant sits in the overlay column on the right edge. */
export function LiveCoachPanel({ state }: { variant: 'dock'; state: CoachState }): JSX.Element {
  return (
    <div data-live-coach-panel className="no-drag flex flex-col gap-4 rounded-[14px] bg-white/[0.04] px-4 py-3.5">
      <TalkBar youShare={state.youShare} />
      <CoachChecklist checklist={state.checklist} />
      <CoachCaptures captures={state.captures} />
    </div>
  )
}
