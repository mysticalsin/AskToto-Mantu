import { useCallback, useEffect, useState } from 'react'
import { Building2, Calendar, Video, RefreshCw, ExternalLink, Save, Sparkles, Users, X } from 'lucide-react'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import type { MonidMeetingPrepResult, MonidSecondBrainSyncResult } from '@shared/monid-prep'
import { SIGN_IN_TO_ENABLE } from '@shared/sso-onboarding'
import { safeHref } from '@shared/safe-url'
import { AgentStatus, InlineOrb } from './AgentStatus'

function fmtTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function EventRow({ ev, monidConfigured }: { ev: CalendarEvent; monidConfigured: boolean }): JSX.Element {
  const joinHref = ev.online ? safeHref(ev.joinUrl) : null
  const monid = typeof window !== 'undefined' ? window.toto?.liveCoach?.monidPrep : undefined
  const [prepOpen, setPrepOpen] = useState(false)
  const [prepBusy, setPrepBusy] = useState(false)
  const [prep, setPrep] = useState<MonidMeetingPrepResult | null>(null)
  const [prepError, setPrepError] = useState<string | null>(null)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncRes, setSyncRes] = useState<MonidSecondBrainSyncResult | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)

  const hasEnrichedPrep = Boolean(
    prep && (prep.ok || prep.people.some((p) => p.sources.length > 0) || Boolean(prep.company))
  )

  const onPrep = async (): Promise<void> => {
    if (!monid) return
    if (prepOpen && (prep || prepError)) {
      setPrepOpen(false)
      return
    }
    setPrepOpen(true)
    if (hasEnrichedPrep || prepBusy) return
    setPrepBusy(true)
    setPrepError(null)
    try {
      const next = await monid
        .enrichMeeting({
          subject: (ev.subject || 'Upcoming meeting').trim().slice(0, 240),
          startIso: ev.start,
          attendees: [],
          includePosts: false
        })
        .catch((error: unknown) => {
          setPrepError(
            error instanceof Error && error.message ? error.message : 'Could not load meeting context. Try again.'
          )
          return null
        })
      if (next) setPrep(next)
    } finally {
      setPrepBusy(false)
    }
  }

  const onSync = async (): Promise<void> => {
    if (!monid || !prep || !hasEnrichedPrep || syncBusy) return
    setSyncBusy(true)
    setSyncError(null)
    try {
      const next = await monid.syncSecondBrain(prep).catch((error: unknown) => {
        setSyncRes(null)
        setSyncError(
          error instanceof Error && error.message ? error.message : 'Could not save to Second Brain. Try again.'
        )
        return null
      })
      if (next) setSyncRes(next)
    } finally {
      setSyncBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.03] px-3 py-2.5">
      <div className="flex items-start gap-3">
        <div className="w-[64px] shrink-0 pt-0.5 text-right">
          <div className="whitespace-nowrap text-[12px] font-medium tabular-nums text-[color:var(--color-ink)]">
            {ev.allDay ? 'All day' : fmtTime(ev.start)}
          </div>
          {!ev.allDay && (
            <div className="whitespace-nowrap text-[11px] tabular-nums text-[color:var(--color-ink-3)]">
              {fmtTime(ev.end)}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">{ev.subject}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[color:var(--color-ink-2)]">
            {ev.location && (
              <span title={ev.location} className="min-w-0 max-w-[180px] truncate">
                {ev.location}
              </span>
            )}
            {ev.attendees > 0 && (
              <span className="inline-flex items-center gap-1">
                <Users size={11} /> {ev.attendees}
              </span>
            )}
            {joinHref && (
              <a
                href={joinHref}
                target="_blank"
                rel="noopener noreferrer"
                className="no-drag inline-flex items-center gap-1 text-[color:var(--color-accent-text)] hover:underline"
              >
                <Video size={11} /> Join <ExternalLink size={9} />
              </a>
            )}
            {monid && monidConfigured && !ev.allDay && ev.attendees > 0 && (
              <button
                type="button"
                onClick={() => void onPrep()}
                className="no-drag focus-ring inline-flex items-center gap-1 rounded-full border border-[var(--color-hair)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)] hover:bg-white/10"
              >
                <Sparkles size={10} aria-hidden="true" />
                {prepBusy ? 'Prepping...' : prepOpen ? 'Hide 360' : 'Prep 360'}
              </button>
            )}
          </div>
        </div>
      </div>

      {prepOpen && (
        <div className="flex flex-col gap-2 border-t border-[var(--color-hair-soft)] pt-2 text-[11px]">
          {prepBusy && <p className="text-[color:var(--color-ink-2)]">Pulling LinkedIn and company context...</p>}
          {!prepBusy && prepError && (
            <p role="alert" className="text-[color:var(--color-danger)]">
              {prepError}
            </p>
          )}
          {!prepBusy && !prepError && prep && !prep.ok && (
            <p className="text-[color:var(--color-ink-3)]">{prep.error ?? 'No external context found.'}</p>
          )}
          {!prepBusy && prep && hasEnrichedPrep && (
            <>
              {prep.people.map((person, idx) => {
                const liHref = person.linkedinUrl ? safeHref(person.linkedinUrl) : null
                return (
                  <div key={`${person.name}-${idx}`} className="flex flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[color:var(--color-ink)]">{person.name}</span>
                      {person.seniority && (
                        <span className="rounded-full bg-[var(--color-accent-soft)] px-1.5 py-px text-[11px] text-[color:var(--color-accent-text)]">
                          {person.seniority}
                        </span>
                      )}
                      {liHref && (
                        <a
                          href={liHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="no-drag inline-flex items-center gap-0.5 text-[color:var(--color-accent-text)] hover:underline"
                        >
                          LinkedIn <ExternalLink size={9} aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    {person.headline && <span className="text-[color:var(--color-ink-2)]">{person.headline}</span>}
                    {person.pastRoles[0] && (
                      <span className="text-[color:var(--color-ink-3)]">
                        Prev: {person.pastRoles[0].title} at {person.pastRoles[0].company}
                      </span>
                    )}
                  </div>
                )
              })}

              {prep.company &&
                (() => {
                  const compLiHref = prep.company.linkedinUrl ? safeHref(prep.company.linkedinUrl) : null
                  const sizeText =
                    prep.company.employeeCount != null
                      ? `${prep.company.employeeCount.toLocaleString('en-US')} employees`
                      : prep.company.companySize
                  return (
                    <div className="flex flex-col gap-0.5 border-t border-[var(--color-hair-soft)] pt-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Building2 size={11} aria-hidden="true" />
                        <span className="font-semibold text-[color:var(--color-ink)]">{prep.company.name}</span>
                        {prep.company.industry && (
                          <span className="text-[color:var(--color-ink-3)]">{prep.company.industry}</span>
                        )}
                        {sizeText && <span className="text-[color:var(--color-ink-3)]">· {sizeText}</span>}
                        {prep.company.headquarters && (
                          <span className="text-[color:var(--color-ink-3)]">· {prep.company.headquarters}</span>
                        )}
                        {compLiHref && (
                          <a
                            href={compLiHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="no-drag inline-flex items-center gap-0.5 text-[color:var(--color-accent-text)] hover:underline"
                          >
                            LinkedIn <ExternalLink size={9} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                      {prep.company.techStack.length > 0 && (
                        <span className="text-[color:var(--color-ink-2)]">
                          Stack: {prep.company.techStack.slice(0, 8).join(', ')}
                        </span>
                      )}
                      {prep.company.recentPosts[0] && (
                        <span className="text-[color:var(--color-ink-3)]">
                          Latest post: {prep.company.recentPosts[0].text}
                        </span>
                      )}
                    </div>
                  )
                })()}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[color:var(--color-ink-3)] tabular-nums">
                  Monid cost ${prep.estimatedCostUsd.toFixed(4)}
                </span>
                <button
                  type="button"
                  onClick={() => void onSync()}
                  disabled={syncBusy || !hasEnrichedPrep}
                  className="no-drag focus-ring inline-flex items-center gap-1 rounded-full border border-[var(--color-hair)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-ink)] hover:bg-white/10 disabled:opacity-50"
                >
                  <Save size={10} aria-hidden="true" />
                  {syncBusy ? 'Saving...' : syncRes?.ok ? 'Saved to Second Brain' : 'Save to Second Brain'}
                </button>
              </div>
              {(syncError || (syncRes && !syncRes.ok)) && (
                <p role="alert" className="text-[11px] text-[color:var(--color-danger)]">
                  {syncError ?? syncRes?.error ?? 'Could not save to Second Brain.'}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Today's Outlook / Microsoft 365 agenda. Pulls on mount; offers a one-click connect when not yet
 *  consented; degrades gracefully when SSO isn't configured or the calendar is unreachable. */
export function AgendaView({ onClose }: { onClose?: () => void } = {}): JSX.Element {
  const [loading, setLoading] = useState(true)
  const [res, setRes] = useState<CalendarTodayResult | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [notConfigured, setNotConfigured] = useState(false)
  const [monidConfigured, setMonidConfigured] = useState(false)

  // Close the standalone Today's agenda popover when clicking outside its window (macOS menu-bar popover UX).
  // Settings -> Calendar tab omits `onClose`, so this never runs inside Settings.
  useEffect(() => {
    if (!onClose || typeof window === 'undefined') return
    const handleBlur = (): void => onClose()
    window.addEventListener('blur', handleBlur)
    return () => window.removeEventListener('blur', handleBlur)
  }, [onClose])

  useEffect(() => {
    const monid = typeof window !== 'undefined' ? window.toto?.liveCoach?.monidPrep : undefined
    if (!monid) return
    let active = true
    void monid
      .status()
      .then((st) => {
        if (active) setMonidConfigured(st.configured === true)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setNotConfigured(false)
    const settings = await window.toto.getSettings().catch(() => null)
    if (settings?.microsoftAuth === 'skipped') {
      setRes({ ok: false, error: SIGN_IN_TO_ENABLE })
      setLoading(false)
      return
    }
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    try {
      setRes(await window.toto.calendarToday(tz))
    } catch {
      setRes({ ok: false, error: 'Calendar unavailable. Try again.' })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const connect = useCallback(async (): Promise<void> => {
    setConnecting(true)
    try {
      const r = await window.toto.signIn()
      if (r.configured === false) {
        setNotConfigured(true)
        return
      }
      if (r.ok) {
        await load()
      } else {
        setRes({ ok: false, error: r.error || 'Sign-in failed.' })
      }
    } catch {
      /* ignore */
    } finally {
      setConnecting(false)
    }
  }, [load])

  const header = (
    <div className="mb-2 flex items-center justify-between px-0.5">
      <div className="flex items-center gap-2 text-[color:var(--color-ink)]">
        <Calendar size={15} className="text-[color:var(--color-accent-text)]" />
        <span className="text-[13px] font-semibold">Today’s agenda</span>
      </div>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh agenda"
          title="Refresh"
          className="no-drag focus-ring grid h-7 w-7 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
        >
          <RefreshCw size={13} />
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close agenda"
            title="Close (Esc)"
            className="no-drag focus-ring grid h-7 w-7 place-items-center rounded-full text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  )

  let body: JSX.Element
  if (loading) {
    body = (
      <div className="flex items-center gap-2 px-1 py-6 text-[12px] text-[color:var(--color-ink-2)]">
        <AgentStatus kind="searching" size="inline" caption />
      </div>
    )
  } else if (res?.ok && res.events && res.events.length > 0) {
    body = (
      <div className="flex flex-col gap-1.5">
        {res.events.map((ev, i) => (
          <EventRow key={`${ev.start}-${ev.subject}-${i}`} ev={ev} monidConfigured={monidConfigured} />
        ))}
      </div>
    )
  } else if (res?.ok) {
    body = <div className="px-1 py-6 text-center text-[12px] text-[color:var(--color-ink-2)]">No meetings today.</div>
  } else if (notConfigured) {
    body = (
      <div className="px-1 py-5 text-[12px] leading-relaxed text-[color:var(--color-ink-2)]">
        This needs your org’s Microsoft sign-in configured first.
      </div>
    )
  } else if (res?.needsConsent) {
    body = (
      <div className="flex flex-col items-center gap-3 px-1 py-5 text-center">
        <p className="text-[12px] leading-relaxed text-[color:var(--color-ink-2)]">
          Read-only. Métis never changes your calendar.
        </p>
        <button
          type="button"
          disabled={connecting}
          onClick={() => void connect()}
          className="no-drag focus-ring inline-flex items-center gap-2 rounded-xl bg-[var(--color-accent)] px-4 py-2 text-[13px] font-medium text-white hover:brightness-110 disabled:opacity-50"
        >
          {connecting ? <InlineOrb kind="connecting" /> : <Calendar size={14} />} Connect Outlook calendar
        </button>
      </div>
    )
  } else {
    // main's calendar:today handler returns this exact string (no needsConsent) when requireAuth() has
    // flipped to false — a dropped/expired account session, not a calendar-scope problem. "Try again"
    // just repeats the identical failed call, so offer the real fix (re-run signIn(), same as `connect`).
    const notSignedIn = res?.error === 'Sign in with your Mantu account first.'
    body = (
      <div className="flex flex-col items-center gap-3 px-1 py-5 text-center">
        <p className="text-[12px] text-[color:var(--color-danger)]">{res?.error || 'Calendar unavailable.'}</p>
        {notSignedIn ? (
          <button
            type="button"
            disabled={connecting}
            onClick={() => void connect()}
            className="no-drag focus-ring inline-flex items-center gap-2 rounded-xl bg-[var(--color-accent)] px-4 py-2 text-[13px] font-medium text-white hover:brightness-110 disabled:opacity-50"
          >
            {connecting ? <InlineOrb kind="connecting" /> : <Calendar size={14} />} Sign in
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void load()}
            className="no-drag focus-ring inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-medium text-[color:var(--color-ink)] hover:bg-white/10"
          >
            <RefreshCw size={13} /> Try again
          </button>
        )}
      </div>
    )
  }

  return (
    // No height cap or inner scroll here: this view renders inside Settings' Calendar tab, whose
    // tabpanel (main.cl-content, flex-1 min-h-0 overflow-y-auto) is the ONE scroll container. A
    // taller nested scroll box trapped the wheel and clipped the bottom of the section.
    <div className="no-drag">
      {header}
      {body}
    </div>
  )
}
