import type { DashboardData } from '../types/data'
import { shortDate } from '../lib/dates'

/** The meetings not read yet, with title, date and attendees only. */
export function UnreadList({ data }: { data: DashboardData }) {
  const unread = data.unread_meetings ?? []
  if (unread.length === 0) return null
  const label = (state: 'waiting' | 'failed'): string =>
    data.ai_ready === false
      ? 'Connect an AI to read them'
      : state === 'failed'
        ? 'Could not be read'
        : 'Waiting to be read'
  return (
    <section aria-label="Meetings not read yet" className="mb-6">
      <h2 className="mb-2 text-sm font-semibold text-white/80">Not read yet</h2>
      <ul className="space-y-1">
        {unread.map((m) => (
          <li key={m.file} className="flex flex-wrap items-center gap-3 text-sm text-white/85">
            <span className="whitespace-nowrap text-xs text-white/40">{shortDate(m.date)}</span>
            <span className="min-w-[180px] flex-1 truncate">{m.title}</span>
            <span className="truncate text-xs text-white/60">{m.attendees.join(', ')}</span>
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
              {label(m.state)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
