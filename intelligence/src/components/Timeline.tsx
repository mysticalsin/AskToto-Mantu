import { useMemo } from 'react'
import type { MeetingRef } from '../types/data'
import { shortDate } from '../lib/dates'
import { OpensMeeting } from './Source'

interface Props {
  meetings: MeetingRef[]
  emptyText?: string
}

/**
 * Shared meeting-history list for entity detail panes (Deal/Account/Person) — every meeting ref the
 * entity was tagged in, newest first. Reused rather than re-implemented per view so "what meetings
 * touched this entity" always reads the same way across Deals/Accounts/People. Undated refs (a hand-built
 * data.json can omit a date; live ingest always stamps one) sort last rather than corrupting the order.
 */
export function Timeline({ meetings, emptyText = 'No meetings recorded yet.' }: Props) {
  const sorted = useMemo(
    () => [...meetings].sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [meetings],
  )

  const named = (m: MeetingRef): string => `${m.title}|${shortDate(m.date)}`
  const seen = new Map<string, number>()
  for (const m of sorted) seen.set(named(m), (seen.get(named(m)) ?? 0) + 1)
  // Saved files are named by day and time; the time is the only thing left to tell twins apart.
  const time = (m: MeetingRef): string => {
    const at = /\d{4}-\d{2}-\d{2}[_ T](\d{2})(\d{2})/.exec(m.file)
    return (seen.get(named(m)) ?? 0) > 1 && at ? ` ${at[1]}:${at[2]}` : ''
  }

  if (sorted.length === 0) {
    return <div className="text-xs text-white/60">{emptyText}</div>
  }

  return (
    <div className="space-y-2">
      {sorted.map((m, i) => (
        <div key={`${m.file}-${i}`} className="flex items-center gap-3 rounded-lg border border-white/5 bg-black/20 px-3 py-2">
          <span className="flex-shrink-0 whitespace-nowrap text-xs text-white/60">
            {shortDate(m.date) || 'Undated'}
            {time(m)}
          </span>
          <span className="min-w-0 flex-1 text-xs text-white/80 [overflow-wrap:anywhere]">
            <OpensMeeting file={m.file}>{m.title || 'Meeting'}</OpensMeeting>
          </span>
        </div>
      ))}
    </div>
  )
}
