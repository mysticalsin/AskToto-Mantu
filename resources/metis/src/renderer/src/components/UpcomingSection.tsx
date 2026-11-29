import { useCallback, useEffect, useState } from 'react'
import { Calendar, RefreshCw } from 'lucide-react'
import { InlineOrb } from './AgentStatus'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { SIGN_IN_TO_ENABLE } from '@shared/sso-onboarding'

// ---------------------------------------------------------------------------
// History's upcoming calendar section (moved unchanged out of RecallView.tsx)
// ---------------------------------------------------------------------------

/** Format a calendar event start/end time for the upcoming row. */
function fmtTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function CompactEventRow({ ev }: { ev: CalendarEvent }): JSX.Element {
  return (
    <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.06]">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-[color:var(--color-ink)]">
          {ev.subject}
        </div>
        {ev.location && (
          <div className="truncate text-[11px] text-[color:var(--color-ink-3)]">
            {ev.location}
          </div>
        )}
      </div>
      <div className="shrink-0 text-right text-[11px] tabular-nums text-[color:var(--color-ink-3)]">
        {ev.allDay ? 'All day' : fmtTime(ev.start)}
      </div>
    </div>
  )
}

export function UpcomingSection({
  onConnectCalendar
}: {
  onConnectCalendar?: () => void
}): JSX.Element {
  const [res, setRes] = useState<CalendarTodayResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [needsIds, setNeedsIds] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    const settings = await window.toto.getSettings().catch(() => null)
    if (settings?.microsoftAuth === 'skipped') {
      setNeedsIds(false)
      setRes({ ok: false, error: SIGN_IN_TO_ENABLE })
      setLoading(false)
      return
    }
    const auth =
      typeof window.toto.authStatus === 'function' ? await window.toto.authStatus().catch(() => null) : null
    const idsFirst = !!auth && auth.configured === false && auth.signedIn !== true
    setNeedsIds(idsFirst)
    if (idsFirst) {
      setRes({ ok: false })
      setLoading(false)
      return
    }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    try {
      setRes(await window.toto.calendarToday(tz))
    } catch {
      setRes({ ok: false, error: 'Calendar unavailable.' })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const showConnect = !loading && (!res?.ok || res?.needsConsent)
  const events = res?.ok && res.events ? res.events.slice(0, 3) : []

  return (
    <div className="mb-1.5">
      <div className="mb-1 flex items-center justify-between px-1">
        <div
          className="cl-eyebrow flex items-center gap-1.5 text-[color:var(--color-ink-3)]"
          style={{ textTransform: 'none', letterSpacing: '0' }}
        >
          {loading ? <InlineOrb kind="searching" /> : <RefreshCw size={10} />}
          Upcoming
        </div>
        {!loading && res?.ok && (
          <button
            type="button"
            onClick={() => void load()}
            aria-label="Refresh calendar"
            className="no-drag focus-ring grid h-5 w-5 place-items-center rounded-full text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
          >
            <RefreshCw size={9} />
          </button>
        )}
      </div>
      {res?.error === SIGN_IN_TO_ENABLE ? (
        <p className="px-2 py-1.5 text-[12px] text-[color:var(--color-ink-2)]">{SIGN_IN_TO_ENABLE}</p>
      ) : showConnect ? (
        <button
          type="button"
          onClick={onConnectCalendar}
          className="no-drag focus-ring flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.06]"
        >
          <Calendar size={13} className="shrink-0 text-[color:var(--color-ink-3)]" />
          <span className="text-[12px] text-[color:var(--color-ink-2)]">
            {needsIds
              ? 'Add your organization’s IDs in Settings → Meetings first.'
              : 'Connect your calendar in Settings → Meetings'}
          </span>
        </button>
      ) : events.length === 0 && !loading ? (
        <div className="px-2 py-1 text-[12px] text-[color:var(--color-ink-3)]">
          No upcoming events today.
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {events.map((ev, i) => (
            <CompactEventRow key={i} ev={ev} />
          ))}
        </div>
      )}
    </div>
  )
}
