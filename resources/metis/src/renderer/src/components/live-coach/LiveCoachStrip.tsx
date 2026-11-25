import { useId, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { visibleCue } from '@shared/live-coach/next-question'
import { CoachStatusLines } from './CoachStatusLines'
import { LiveCoachPanel } from './LiveCoachPanel'

/** The top placement: the chip and the line to say, or the idle line, and a button that opens the same panel underneath. */
export function LiveCoachStrip({
  state,
  aiReady,
  onDone,
  onNotUseful,
  onAction
}: {
  state: CoachState
  /** Main's answer on whether any AI could run the model check. Null or absent means not asked yet. */
  aiReady?: boolean | null
  onDone(): void
  onNotUseful(): void
  onAction?(): void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const copy = LIVE_COACH_COPY.strip
  const cue = visibleCue(state)
  const Chevron = open ? ChevronUp : ChevronDown
  return (
    <div className="flex flex-col gap-2">
      <div
        data-live-coach-strip
        className="no-drag flex items-center justify-between gap-3 rounded-[14px] px-3.5 py-2 text-[13px] text-[color:var(--color-ink)]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          {cue ? (
            <>
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-[color:var(--color-ink-2)]">
                {cue.chip}
              </span>
              <span className="font-serif italic">{`“${cue.say}”`}</span>
            </>
          ) : (
            state.status === 'on' && <span>{LIVE_COACH_COPY.idle}</span>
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
      <CoachStatusLines state={state} aiReady={aiReady} />
      {open && (
        <div id={panelId}>
          <LiveCoachPanel
            variant="dock"
            state={state}
            aiReady={aiReady}
            status={false}
            onDone={onDone}
            onNotUseful={onNotUseful}
            {...(onAction ? { onAction } : {})}
          />
        </div>
      )}
    </div>
  )
}
