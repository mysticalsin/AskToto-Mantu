import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CaptureItem } from '@shared/live-coach/types'

const SHOWN_PER_KIND = 3
const KINDS: ReadonlyArray<{ kind: CaptureItem['kind']; heading: string }> = [
  { kind: 'pain', heading: LIVE_COACH_COPY.headings.pains },
  { kind: 'tool', heading: LIVE_COACH_COPY.headings.tools },
  { kind: 'person', heading: LIVE_COACH_COPY.headings.people },
  { kind: 'commitment', heading: LIVE_COACH_COPY.headings.commitments }
]

/** What the coach noted: the last three of each kind, with the total in the heading. */
export function CoachCaptures({ captures }: { captures: readonly CaptureItem[] }): JSX.Element {
  const groups = KINDS.map(({ kind, heading }) => ({ heading, items: captures.filter((c) => c.kind === kind) })).filter(
    (g) => g.items.length > 0
  )
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[13px] font-medium text-[color:var(--color-ink)]">{LIVE_COACH_COPY.headings.captured}</div>
      {groups.length === 0 ? (
        <p className="text-[12px] text-[color:var(--color-ink-2)]">{LIVE_COACH_COPY.capturedEmpty}</p>
      ) : (
        groups.map((g) => (
          <div key={g.heading} className="flex flex-col gap-0.5">
            <div className="text-[12px] font-medium text-[color:var(--color-ink-2)]">
              {g.heading} ({g.items.length})
            </div>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {g.items.slice(-SHOWN_PER_KIND).map((c) => (
                <li key={`${c.t}:${c.text}`} className="text-[13px] leading-snug text-[color:var(--color-ink)]">
                  {c.text}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  )
}
