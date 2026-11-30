import { useEffect } from 'react'
import { Briefcase, CalendarClock, Sparkles, Users, X } from 'lucide-react'
import type { ExternalPreBriefPayload } from '@shared/external-prebrief'

export interface ExternalPreBriefPopupProps {
  payload: ExternalPreBriefPayload | null
  onDismiss: () => void
  onOpenCoach: () => void
}

const FALLBACK_TTL_MS = 5 * 60_000
const MAX_TTL_MS = 6 * 60_000

/** Milliseconds until the popup should auto-dismiss at T = 0 (or fallback after 5 min). */
export function remainingPreBriefMs(startIso: string, nowMs: number = Date.now()): number {
  const startMs = Date.parse(startIso)
  if (!Number.isFinite(startMs)) return FALLBACK_TTL_MS
  return Math.max(0, Math.min(MAX_TTL_MS, startMs - nowMs))
}

/**
 * Floating 5-minute external pre-meeting recap card.
 * Uses only design tokens from tokens.css (zero raw hex literals) and clears automatically at T = 0.
 */
export function ExternalPreBriefPopup({
  payload,
  onDismiss,
  onOpenCoach
}: ExternalPreBriefPopupProps): JSX.Element | null {
  useEffect(() => {
    if (!payload) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onDismiss()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [payload, onDismiss])

  useEffect(() => {
    if (!payload) return
    const remaining = remainingPreBriefMs(payload.startIso)
    const timer = window.setTimeout(() => {
      onDismiss()
    }, remaining)
    return () => window.clearTimeout(timer)
  }, [payload, onDismiss])

  if (!payload) return null

  const hasContext = payload.deals.length > 0 || payload.lastMeeting !== null || payload.win !== null

  return (
    <section
      role="region"
      aria-label="External meeting recap"
      data-testid="external-prebrief-popup"
      className="no-drag fade-up glass-strong relative z-[var(--z-popover)] w-full max-w-[520px] self-center rounded-[var(--radius-lg)] border border-[var(--color-hair-strong)] px-4 py-3.5 text-left"
    >
      {/* Top bar: countdown pill + company badge + dismiss */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--color-hair-strong)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold tracking-tight text-[var(--color-accent-text)]">
            <CalendarClock size={12} aria-hidden="true" />
            Starts in {payload.minutesUntil} min
          </span>
          <span className="truncate rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-ink-2)]">
            {payload.company}
          </span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss pre-meeting recap"
          className="focus-ring inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-ink-3)] transition-colors hover:bg-[var(--color-chip-wash)] hover:text-[var(--color-ink)]"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      {/* Meeting title */}
      <h2 className="mt-2 truncate text-[15px] font-semibold leading-snug text-[var(--color-ink)]">
        {payload.subject}
      </h2>

      {/* Attendees */}
      {payload.attendees.length > 0 && (
        <div className="mt-2.5">
          <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-[var(--color-ink-3)]">
            <Users size={11} aria-hidden="true" />
            <span>Who&apos;s in the meeting</span>
          </div>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {payload.attendees.map((person) => (
              <li
                key={`${person.name}-${person.domain}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-2 py-1 text-[12px] leading-tight"
              >
                <span className="truncate font-medium text-[var(--color-ink)]">{person.name}</span>
                <span className="truncate text-[11px] text-[var(--color-ink-3)]">{person.role ?? person.domain}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Context recap */}
      <div className="mt-3 flex flex-col gap-2 border-t border-[var(--color-hair-soft)] pt-2.5">
        {payload.deals.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-[var(--color-ink-3)]">
              <Briefcase size={11} aria-hidden="true" />
              Open deals
            </span>
            {payload.deals.map((deal) => (
              <span
                key={`${deal.name}-${deal.stage}`}
                className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] text-[var(--color-ink)]"
              >
                <span className="font-medium">{deal.name}</span>
                {deal.stage && <span className="text-[var(--color-accent-text)]">({deal.stage})</span>}
              </span>
            ))}
          </div>
        )}

        {payload.lastMeeting && (
          <div className="rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wider text-[var(--color-ink-3)]">
              <span>Last meeting</span>
              {payload.lastMeeting.date && <span>{payload.lastMeeting.date}</span>}
            </div>
            <p className="mt-1 text-[12px] leading-snug text-[var(--color-ink-2)]">{payload.lastMeeting.recap}</p>
            {payload.lastMeeting.followUps.length > 0 && (
              <ul className="mt-1.5 flex flex-col gap-0.5 text-[11px] text-[var(--color-ink-3)]">
                {payload.lastMeeting.followUps.map((item) => (
                  <li key={item} className="truncate">
                    Open follow-up: {item}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {payload.win && (
          <div className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-success-soft)] px-2.5 py-1.5 text-[11px] leading-snug text-[var(--color-success)]">
            <Sparkles size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{payload.win}</span>
          </div>
        )}

        {!hasContext && payload.fallbackLine && (
          <p className="text-[12px] text-[var(--color-ink-3)]">{payload.fallbackLine}</p>
        )}
      </div>

      {/* Bottom actions */}
      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onDismiss}
          className="focus-ring rounded-[var(--radius-control)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-ink-2)] transition-colors hover:bg-[var(--color-re-fill-10)] hover:text-[var(--color-ink)]"
        >
          Dismiss
        </button>
        <button
          type="button"
          onClick={onOpenCoach}
          className="focus-ring rounded-[var(--radius-control)] bg-[var(--color-accent)] px-3 py-1.5 text-[12px] font-semibold text-[var(--color-ink)] shadow-[var(--shadow-accent-button)] transition-opacity hover:opacity-90"
        >
          Open Coach
        </button>
      </div>
    </section>
  )
}
