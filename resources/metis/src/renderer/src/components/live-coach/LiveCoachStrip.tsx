import { useId, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { CHECKLIST_ITEMS } from '@shared/live-coach/types'
import { LiveCoachPanel } from './LiveCoachPanel'

const Separator = (): JSX.Element => (
  <span aria-hidden="true" className="text-[color:var(--color-ink-2)]">
    {'·'}
  </span>
)

/** The top placement: one line of numbers that opens the same panel underneath. */
export function LiveCoachStrip({ state }: { state: CoachState }): JSX.Element {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const copy = LIVE_COACH_COPY.strip
  const done = CHECKLIST_ITEMS.filter((item) => state.checklist[item] === 'done').length
  const commitments = state.captures.filter((c) => c.kind === 'commitment').length
  const commitmentText = copy.commitments.replace('{n}', String(commitments))
  const Chevron = open ? ChevronUp : ChevronDown
  return (
    <div className="flex flex-col gap-2">
      <div
        data-live-coach-strip
        className="no-drag flex items-center justify-between gap-3 rounded-[14px] bg-white/[0.04] px-3.5 py-2 text-[13px] text-[color:var(--color-ink)]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          {state.youShare === null ? (
            state.status === 'on' && <span>{LIVE_COACH_COPY.idle}</span>
          ) : (
            <>
              <span>{copy.you.replace('{p}', String(Math.round(state.youShare * 100)))}</span>
              <Separator />
              <span>{copy.progress.replace('{done}', String(done))}</span>
              <Separator />
              <span>{commitments === 1 ? commitmentText.replace('commitments', 'commitment') : commitmentText}</span>
            </>
          )}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(!open)}
          className="no-drag cl-focus inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-[13px] font-medium hover:bg-white/15"
        >
          {open ? copy.close : copy.open}
          <Chevron size={14} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div id={panelId}>
          <LiveCoachPanel variant="dock" state={state} />
        </div>
      )}
    </div>
  )
}
