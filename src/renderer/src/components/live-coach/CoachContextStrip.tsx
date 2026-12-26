import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'

const HEADING = 'text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-ink-3)]'
const LINE = 'text-[13px] text-[color:var(--color-ink)]'

function countSummary(peopleCount: number, dealsCount: number): string | null {
  const parts: string[] = []
  if (peopleCount > 0) parts.push(`${peopleCount} ${peopleCount === 1 ? 'person' : 'people'}`)
  if (dealsCount > 0) parts.push(`${dealsCount} ${dealsCount === 1 ? 'open deal' : 'open deals'}`)
  return parts.length > 0 ? parts.join(' · ') : null
}

/**
 * Account context for the meeting. Renders only what the brain returned. No motion, and no news block
 * when there is no cached headline.
 */
export function CoachContextBody({ value }: { value: CoachMeetingContext | null }): JSX.Element | null {
  if (!value || value.kind === 'unavailable' || value.kind === 'empty') return null
  if (value.kind === 'loading') {
    return (
      <section aria-label="Customer context" data-coach-context data-coach-loading className="no-drag px-1">
        <p className={LINE}>{`Loading ${value.title}`}</p>
      </section>
    )
  }
  if (value.kind === 'none') {
    return (
      <section aria-label="Customer context" data-coach-context data-coach-empty className="no-drag px-1">
        <p className={LINE}>{value.line}</p>
      </section>
    )
  }
  const summary = countSummary(value.people.length, value.deals.length)
  return (
    <section aria-label="Customer context" data-coach-context className="no-drag flex flex-col gap-2.5 px-1">
      <div className="coach-ctx__header flex min-w-0 items-baseline justify-between gap-2 pb-1.5">
        <p
          data-coach-account
          title={value.company}
          className="min-w-0 truncate text-[13px] font-semibold text-[color:var(--color-ink)]"
        >
          {value.company}
        </p>
        {summary ? (
          <span className="shrink-0 text-[11px] font-medium tabular-nums text-[color:var(--color-ink-3)]">
            {summary}
          </span>
        ) : null}
      </div>

      {value.people.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className={HEADING}>People</h3>
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {value.people.map((person) => {
              const label = person.role ? `${person.name}, ${person.role}` : person.name
              return (
                <li
                  key={label}
                  data-coach-person
                  title={label}
                  className="coach-ctx__pill inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px]"
                >
                  <span className="min-w-0 truncate font-medium text-[color:var(--color-ink)]">{person.name}</span>
                  {person.role ? (
                    <span className="coach-ctx__badge min-w-0 truncate rounded-full px-1.5 py-px text-[11px]">
                      {person.role}
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {value.deals.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className={HEADING}>Open deals</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {value.deals.map((deal) => {
              const label = deal.stage ? `${deal.name} (${deal.stage})` : deal.name
              return (
                <li
                  key={label}
                  data-coach-deal
                  title={label}
                  className="coach-ctx__deal flex min-w-0 items-center justify-between gap-2 rounded-[10px] px-2.5 py-1.5 text-[12px]"
                >
                  <span className="min-w-0 truncate font-medium text-[color:var(--color-ink)]">{deal.name}</span>
                  {deal.stage ? (
                    <span className="coach-ctx__stage shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium">
                      {deal.stage}
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {value.meetings.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className={HEADING}>Previous meetings</h3>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {value.meetings.map((meeting) => (
              <li
                key={`${meeting.date}:${meeting.recap}`}
                data-coach-meeting
                className="coach-ctx__meeting flex min-w-0 flex-col gap-1.5 rounded-[10px] px-2.5 py-2"
              >
                <div className="flex min-w-0 items-start gap-2">
                  {meeting.date ? (
                    <span className="coach-ctx__date shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums">
                      {meeting.date}
                    </span>
                  ) : null}
                  <p className="min-w-0 text-[12px] leading-snug text-[color:var(--color-ink)]">{meeting.recap}</p>
                </div>
                {meeting.followUps.length > 0 ? (
                  <ul data-coach-followups className="m-0 flex list-none flex-col gap-1 p-0">
                    {meeting.followUps.map((item) => (
                      <li
                        key={item}
                        className="coach-ctx__followup min-w-0 pl-2 text-[12px] leading-snug text-[color:var(--color-ink-2)]"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {value.wins.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className={HEADING}>Win</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {value.wins.map((win) => (
              <li
                key={`${win.source}:${win.text}`}
                className="flex min-w-0 flex-wrap items-baseline gap-1.5 text-[12px] leading-snug text-[color:var(--color-ink)]"
              >
                <span className="min-w-0">{win.text}</span>
                <span className="coach-ctx__source shrink-0 rounded-full px-2 py-px text-[11px]">{win.source}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {value.news.length > 0 ? (
        <div data-coach-news className="flex flex-col gap-1">
          <h3 className={HEADING}>News</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {value.news.map((item) => {
              const meta = item.date ? `${item.source}, ${item.date}` : item.source
              return (
                <li
                  key={`${meta}:${item.text}`}
                  className="flex min-w-0 flex-wrap items-baseline gap-1.5 text-[12px] leading-snug text-[color:var(--color-ink)]"
                >
                  <span className="min-w-0">{item.text}</span>
                  <span className="coach-ctx__source shrink-0 rounded-full px-2 py-px text-[11px]">{meta}</span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
