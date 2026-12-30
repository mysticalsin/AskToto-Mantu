import { useCallback, useEffect, useRef, useState } from 'react'
import { Calendar, RefreshCw } from 'lucide-react'
import { InlineOrb } from './AgentStatus'
import { localDay } from '@shared/brain-decision-labels'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { SIGN_IN_TO_ENABLE } from '@shared/sso-onboarding'
import { SIGN_IN_INDEX_COPY } from '../lib/intelligence-update'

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

/** How often the list looks at the clock, so that a meeting that ends while History stays open leaves it. */
const LOOK_AT_CLOCK_MS = 30_000

/** The next three events of today: what is over is left out, and a whole-day event never takes the place of a meeting. */
export function stillToCome(events: CalendarEvent[], now: number): CalendarEvent[] {
  const timed = events.filter((ev) => !ev.allDay && !(new Date(ev.end).getTime() <= now))
  return [...timed, ...events.filter((ev) => ev.allDay)].slice(0, 3)
}

/** The calendar did not answer just now, but it is connected. Without a sign-in, trying again does not help. */
const isAway = (res: CalendarTodayResult | null): boolean =>
  !!res?.error && !res.needsConsent && ![SIGN_IN_TO_ENABLE, SIGN_IN_INDEX_COPY].includes(res.error)

async function readToday(): Promise<CalendarTodayResult> {
  const settings = await window.toto.getSettings().catch(() => null)
  if (settings?.microsoftAuth === 'skipped') return { ok: false, error: SIGN_IN_TO_ENABLE }
  try {
    return await window.toto.calendarToday(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  } catch {
    return { ok: false, error: 'Calendar unavailable.' }
  }
}

function CompactEventRow({ ev }: { ev: CalendarEvent }): JSX.Element {
  return (
    <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.06]">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-[color:var(--color-ink)]">{ev.subject}</div>
        {ev.location && <div className="truncate text-[11px] text-[color:var(--color-ink-3)]">{ev.location}</div>}
      </div>
      <div className="shrink-0 text-right text-[11px] tabular-nums text-[color:var(--color-ink-3)]">
        {ev.allDay ? 'All day' : fmtTime(ev.start)}
      </div>
    </div>
  )
}

export function UpcomingSection({ onConnectCalendar }: { onConnectCalendar?: () => void }): JSX.Element {
  const [res, setRes] = useState<CalendarTodayResult | null>(null)
  const [loading, setLoading] = useState(true)
  /** The day for which the calendar last gave an answer. */
  const answeredFor = useRef('')
  /** The calendar did not answer the last time. */
  const unanswered = useRef(false)

  const load = useCallback(async (): Promise<void> => {
    const today = localDay()
    setLoading(true)
    const answer = await readToday()
    unanswered.current = isAway(answer)
    if (!unanswered.current) answeredFor.current = today
    setRes(answer)
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Back online, or come back to: a calendar that did not answer is asked once more. The overlay never reports
  // itself hidden while it is shown, so coming back to it is a focus event.
  useEffect(() => {
    const lookAgain = (): void => {
      if (!unanswered.current || document.visibilityState === 'hidden') return
      unanswered.current = false // focus and visibility arrive together: one question is enough
      void load()
    }
    window.addEventListener('online', lookAgain)
    window.addEventListener('focus', lookAgain)
    document.addEventListener('visibilitychange', lookAgain)
    return () => {
      window.removeEventListener('online', lookAgain)
      window.removeEventListener('focus', lookAgain)
      document.removeEventListener('visibilitychange', lookAgain)
    }
  }, [load])

  const [, lookAtClock] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => {
      lookAtClock((n) => n + 1)
      // After midnight it is another list. It is read until the calendar answers: just after a sleep it may not.
      if (answeredFor.current && answeredFor.current !== localDay()) void load()
    }, LOOK_AT_CLOCK_MS)
    return () => clearInterval(timer)
  }, [load])

  const away = !loading && isAway(res)
  const showConnect = !loading && !away && (!res?.ok || res?.needsConsent)
  const events = res?.ok && res.events ? stillToCome(res.events, Date.now()) : []

  return (
    <div className="mb-1.5">
      <div className="mb-1 flex items-center justify-between px-1">
        <div className="cl-eyebrow flex items-center gap-1.5 text-[color:var(--color-ink-3)]">
          {loading ? <InlineOrb kind="searching" /> : <RefreshCw size={10} />}
          Upcoming
        </div>
        {!loading && (res?.ok || away) && (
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
      ) : away ? (
        <p className="px-2 py-1 text-[12px] text-[color:var(--color-ink-3)]">{res?.error}</p>
      ) : showConnect ? (
        <button
          type="button"
          onClick={onConnectCalendar}
          className="no-drag focus-ring flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.06]"
        >
          <Calendar size={13} className="shrink-0 text-[color:var(--color-ink-3)]" />
          <span className="text-[12px] text-[color:var(--color-ink-2)]">Connect your calendar</span>
        </button>
      ) : events.length === 0 && !loading ? (
        <div className="px-2 py-1 text-[12px] text-[color:var(--color-ink-3)]">No upcoming events today.</div>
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
