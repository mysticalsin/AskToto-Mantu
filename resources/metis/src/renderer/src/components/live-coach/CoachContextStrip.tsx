import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'

const QUIET = 'text-[12px] text-[color:var(--color-ink-2)]'
const LINE = 'text-[13px] text-[color:var(--color-ink)]'

function block(title: string, rows: string[]): JSX.Element | null {
  if (rows.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <h3 className={`text-[12px] font-medium ${QUIET}`}>{title}</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {rows.map((row) => (
          <li key={row} className={LINE}>
            {row}
          </li>
        ))}
      </ul>
    </div>
  )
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
  const people = value.people.map((person) => (person.role ? `${person.name}, ${person.role}` : person.name))
  const deals = value.deals.map((deal) => (deal.stage ? `${deal.name} (${deal.stage})` : deal.name))
  const meetings = value.meetings.map((meeting) => {
    const follow = meeting.followUps.length > 0 ? ` Follow-ups: ${meeting.followUps.join('; ')}.` : ''
    return `${meeting.date}: ${meeting.recap}.${follow}`
  })
  const wins = value.wins.map((win) => `${win.text} (${win.source})`)
  const news = value.news.map((item) => (item.date ? `${item.text} (${item.source}, ${item.date})` : item.text))
  return (
    <section aria-label="Customer context" data-coach-context className="no-drag flex flex-col gap-2 px-1">
      <p data-coach-account className={`text-[13px] font-medium ${LINE}`}>
        {value.company}
      </p>
      {block('People', people)}
      {block('Open deals', deals)}
      {block('Previous meetings', meetings)}
      {block('Win', wins)}
      {news.length > 0 ? <div data-coach-news>{block('News', news)}</div> : null}
    </section>
  )
}
