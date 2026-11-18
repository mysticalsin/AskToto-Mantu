import { Check, Circle, Minus } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CHECKLIST_ITEMS, type ChecklistItem, type ChecklistState } from '@shared/live-coach/types'

/** Words for a screen reader. An item the coach cannot check says so instead of looking undone. */
const STATE_WORDS: Record<ChecklistState, string> = {
  done: 'done',
  open: 'not done yet',
  unknown: 'not checked yet'
}

function Mark({ state }: { state: ChecklistState }): JSX.Element {
  if (state === 'done') return <Check size={14} aria-hidden="true" className="text-[var(--cl-primary)]" />
  if (state === 'open') return <Circle size={14} aria-hidden="true" className="text-[color:var(--color-ink-2)]" />
  return <Minus size={14} aria-hidden="true" className="text-[color:var(--color-ink-2)] opacity-60" />
}

/** The seven discovery points, in a fixed order. Done is a check, open is an empty circle, unknown is a dash. */
export function CoachChecklist({ checklist }: { checklist: Record<ChecklistItem, ChecklistState> }): JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[13px] font-medium text-[color:var(--color-ink)]">{LIVE_COACH_COPY.headings.checklist}</div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {CHECKLIST_ITEMS.map((item) => {
          const label = LIVE_COACH_COPY.checklistLabels[item]
          return (
            <li
              key={item}
              data-checklist-row
              aria-label={`${label}: ${STATE_WORDS[checklist[item]]}`}
              className="flex items-center gap-2 text-[13px] text-[color:var(--color-ink)]"
            >
              <Mark state={checklist[item]} />
              <span>{label}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
