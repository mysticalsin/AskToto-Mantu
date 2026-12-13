import { useEffect, useState } from 'react'
import {
  Briefcase,
  Building2,
  CalendarClock,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Mic,
  Sparkles,
  Users,
  X
} from 'lucide-react'
import type { ExternalPreBriefPayload } from '@shared/external-prebrief'
import { overlayRestsHidden, type OverlayLayout } from '@shared/overlay-chrome'
import { safeHref } from '@shared/safe-url'

export interface ExternalPreBriefPopupProps {
  payload: ExternalPreBriefPayload | null
  onDismiss: () => void
  onOpenCoach: () => void
  /** Optional 1-click Start Listen directly from the 10-minute pre-call insight card. */
  onStartListen?: () => void
  /** True when Hide from screen capture (Private view) is enabled. */
  stealth?: boolean
  /** True when the overlay is hidden or parked so the recap hides in sync. */
  overlayHidden?: boolean
}

const FALLBACK_TTL_MS = 10 * 60_000
const MAX_TTL_MS = 11 * 60_000
const COUNTDOWN_TICK_MS = 30_000

/** True when the overlay is peeked or parked at rest in Hide layout so the pre-brief hides in sync. */
export function isExternalPreBriefOverlayHidden(input: {
  overlayPeeked: boolean
  overlayLayout: OverlayLayout
  overlaySurfaceRevealed: boolean
  overlaySpring: string
}): boolean {
  if (input.overlayPeeked) return true
  return overlayRestsHidden(input.overlayLayout) && !input.overlaySurfaceRevealed && input.overlaySpring === 'rest'
}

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
  onOpenCoach,
  onStartListen,
  stealth = false,
  overlayHidden = false
}: ExternalPreBriefPopupProps): JSX.Element | null {
  useEffect(() => {
    if (!payload || overlayHidden) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation?.()
        onDismiss()
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [payload, overlayHidden, onDismiss])

  const payloadKey = payload ? `${payload.meetingKey}:${payload.minutesUntil}:${payload.startIso}` : null
  const [countdown, setCountdown] = useState<{ key: string; minutes: number } | null>(null)
  const displayedMinutes =
    payloadKey !== null && countdown?.key === payloadKey ? countdown.minutes : Math.max(0, payload?.minutesUntil ?? 0)

  useEffect(() => {
    if (!payload || payloadKey === null) return
    const openedAtMs = Date.now()
    const initialMinutes = Math.max(0, payload.minutesUntil)
    const parsedStartMs = Date.parse(payload.startIso)
    const useWallClock = Number.isFinite(parsedStartMs) && parsedStartMs > openedAtMs
    const tick = (): void => {
      const nowMs = Date.now()
      const next = useWallClock
        ? Math.max(0, Math.ceil((parsedStartMs - nowMs) / 60_000))
        : Math.max(0, initialMinutes - Math.floor((nowMs - openedAtMs) / 60_000))
      setCountdown((prev) =>
        prev?.key === payloadKey && prev.minutes === next ? prev : { key: payloadKey, minutes: next }
      )
    }
    const interval = window.setInterval(tick, COUNTDOWN_TICK_MS)
    return () => window.clearInterval(interval)
  }, [payload, payloadKey])

  useEffect(() => {
    if (!payload) return
    const remaining = remainingPreBriefMs(payload.startIso)
    const timer = window.setTimeout(() => {
      onDismiss()
    }, remaining)
    return () => window.clearTimeout(timer)
  }, [payload, onDismiss])

  if (!payload || overlayHidden) return null

  const recentMemos = payload.recentMemos ?? []
  const hasContext =
    payload.deals.length > 0 ||
    payload.lastMeeting !== null ||
    payload.win !== null ||
    recentMemos.length > 0 ||
    Boolean(payload.companySnapshot)

  return (
    <section
      role="region"
      aria-label="External meeting recap"
      data-testid="external-prebrief-popup"
      data-stealth={stealth ? 'true' : 'false'}
      className={`no-drag fade-up glass-strong relative z-[var(--z-popover)] w-full max-w-[520px] self-center rounded-[var(--radius-lg)] border border-[var(--color-hair-strong)] px-4 py-4 text-left shadow-[var(--shadow-panel)] ${
        stealth ? 'aw-hidden-rainbow' : ''
      }`}
    >
      {/* Top bar: countdown pill + company badge + visibility indicator + dismiss */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--color-re-chip-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold tracking-tight tabular-nums text-[var(--color-accent-text)]">
            <CalendarClock size={12} aria-hidden="true" />
            Starts in {displayedMinutes} min
          </span>
          <span className="truncate rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--color-ink-2)]">
            {payload.company}
          </span>
          <span
            data-prebrief-visibility={stealth ? 'private' : 'visible'}
            className={
              stealth
                ? 'inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--color-re-chip-border)] bg-[var(--color-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-accent-text)]'
                : 'inline-flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-ink-3)]'
            }
          >
            {stealth ? (
              <>
                <EyeOff size={11} aria-hidden="true" />
                <span>Hidden from screen share</span>
              </>
            ) : (
              <>
                <Eye size={11} aria-hidden="true" />
                <span>Visible</span>
              </>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss pre-meeting recap"
          className="focus-ring inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-transparent text-[var(--color-ink-3)] transition-colors hover:border-[var(--color-hair)] hover:bg-[var(--color-chip-wash)] hover:text-[var(--color-ink)]"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      {/* Meeting title */}
      <h2 className="mt-2.5 truncate text-[15px] font-semibold leading-snug tracking-tight text-[var(--color-ink)]">
        {payload.subject}
      </h2>

      {/* Attendees */}
      {payload.attendees.length > 0 && (
        <div className="mt-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink-3)]">
            <Users size={11} aria-hidden="true" />
            <span>Attendees</span>
          </div>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {payload.attendees.map((person) => {
              const liHref = person.linkedinUrl ? safeHref(person.linkedinUrl) : null
              return (
                <li
                  key={`${person.name}-${person.domain}`}
                  className="flex max-w-full flex-col gap-0.5 rounded-[var(--radius-md)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-1.5 text-[12px] leading-tight"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium text-[var(--color-ink)]">{person.name}</span>
                    <span className="truncate rounded-[var(--radius-pill)] bg-[var(--color-hair-soft)] px-1.5 py-px text-[11px] text-[var(--color-ink-3)]">
                      {person.role ?? person.domain}
                    </span>
                    {person.seniority && (
                      <span className="rounded-[var(--radius-pill)] bg-[var(--color-accent-soft)] px-1.5 py-px text-[11px] font-medium text-[var(--color-accent-text)]">
                        {person.seniority}
                      </span>
                    )}
                    {liHref && (
                      <a
                        href={liHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="no-drag inline-flex items-center gap-0.5 text-[11px] text-[color:var(--color-accent-text)] hover:underline"
                      >
                        LinkedIn <ExternalLink size={9} aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  {person.headline && (
                    <span className="truncate text-[11px] text-[var(--color-ink-2)]">{person.headline}</span>
                  )}
                  {person.pastRole && (
                    <span className="truncate text-[11px] text-[var(--color-ink-3)]">Prev: {person.pastRole}</span>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Context recap */}
      <div className="mt-3 flex flex-col gap-2.5 border-t border-[var(--color-hair-soft)] pt-3">
        {payload.companySnapshot &&
          (() => {
            const compLiHref = payload.companySnapshot.linkedinUrl
              ? safeHref(payload.companySnapshot.linkedinUrl)
              : null
            return (
              <div className="rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wider text-[var(--color-ink-3)]">
                    <Building2 size={11} aria-hidden="true" />
                    Company 360
                  </span>
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-[var(--color-ink-2)]">
                    {[
                      payload.companySnapshot.industry,
                      payload.companySnapshot.companySize,
                      payload.companySnapshot.headquarters
                    ]
                      .filter(Boolean)
                      .join(' · ')}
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
                  </span>
                </div>
                {payload.companySnapshot.techStack.length > 0 && (
                  <p
                    title={payload.companySnapshot.techStack.join(', ')}
                    className="mt-1 truncate text-[11px] text-[var(--color-ink-2)]"
                  >
                    Stack: {payload.companySnapshot.techStack.join(', ')}
                  </p>
                )}
                {payload.companySnapshot.latestPost && (
                  <p className="mt-1 line-clamp-2 text-[11px] text-[var(--color-ink-3)]">
                    Latest LinkedIn post: {payload.companySnapshot.latestPost}
                  </p>
                )}
              </div>
            )
          })()}

        {payload.deals.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink-3)]">
              <Briefcase size={11} aria-hidden="true" />
              Open deals
            </span>
            <div className="flex flex-wrap gap-1.5">
              {payload.deals.map((deal) => (
                <span
                  key={`${deal.name}-${deal.stage}`}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--color-re-chip-border)] bg-[var(--color-accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--color-ink)]"
                >
                  <span className="font-medium">{deal.name}</span>
                  {deal.stage && <span className="font-medium text-[var(--color-accent-text)]">({deal.stage})</span>}
                </span>
              ))}
            </div>
          </div>
        )}

        {payload.lastMeeting && (
          <div className="rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink-3)]">
              <span>Last meeting</span>
              {payload.lastMeeting.date && (
                <span className="rounded-[var(--radius-sm)] bg-[var(--color-hair-soft)] px-1.5 py-0.5 text-[11px] font-medium normal-case tracking-normal tabular-nums text-[var(--color-ink-2)]">
                  {payload.lastMeeting.date}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--color-ink-2)]">{payload.lastMeeting.recap}</p>
            {payload.lastMeeting.followUps.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1 text-[11px] text-[var(--color-ink-2)]">
                {payload.lastMeeting.followUps.map((item) => (
                  <li key={item} className="truncate border-l-2 border-[var(--color-warn)] pl-2 leading-snug">
                    Open follow-up: {item}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {payload.win && (
          <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-success-soft)] px-3 py-2 text-[11px] leading-snug text-[var(--color-success)]">
            <Sparkles size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{payload.win}</span>
          </div>
        )}

        {recentMemos.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-ink-3)]">
              <Mic size={11} aria-hidden="true" />
              Related voice notes
            </span>
            <ul className="flex flex-col gap-1">
              {recentMemos.map((memo) => (
                <li
                  key={memo.id}
                  className="rounded-[var(--radius-sm)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-2.5 py-1.5 text-[11px] text-[var(--color-ink-2)]"
                >
                  <span className="font-semibold text-[var(--color-ink)]">{memo.title}: </span>
                  <span>{memo.snippet}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(payload.suggestedTemplate || payload.filingTarget) && (
          <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px] text-[var(--color-ink-3)]">
            {payload.suggestedTemplate && (
              <span className="inline-flex items-center gap-1">
                <FileText size={11} aria-hidden="true" />
                <span>Template: {payload.suggestedTemplate.name}</span>
              </span>
            )}
            {payload.filingTarget && (
              <span className="inline-flex items-center gap-1">
                <FolderOpen size={11} aria-hidden="true" />
                <span>Files to: {payload.filingTarget}</span>
              </span>
            )}
          </div>
        )}

        {!hasContext && payload.fallbackLine && (
          <p className="rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2 text-[12px] text-[var(--color-ink-3)]">
            {payload.fallbackLine}
          </p>
        )}
      </div>

      {/* Bottom actions */}
      <div className="mt-3.5 flex items-center justify-end gap-2 border-t border-[var(--color-hair-soft)] pt-3">
        <button
          type="button"
          onClick={onDismiss}
          className="focus-ring rounded-[var(--radius-control)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-ink-2)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)] hover:text-[var(--color-ink)]"
        >
          Dismiss
        </button>
        {onStartListen && (
          <button
            type="button"
            onClick={onStartListen}
            className="focus-ring rounded-[var(--radius-control)] border border-[var(--color-re-chip-border)] bg-[var(--color-accent-soft)] px-3 py-1.5 text-[12px] font-semibold text-[var(--color-accent-text)] transition-opacity hover:opacity-90"
          >
            Start Listen
          </button>
        )}
        <button
          type="button"
          onClick={onOpenCoach}
          className="focus-ring rounded-[var(--radius-control)] bg-[var(--color-accent)] px-3.5 py-1.5 text-[12px] font-semibold text-[var(--color-ink)] shadow-[var(--shadow-accent-button)] transition-opacity hover:opacity-90"
        >
          Open Coach
        </button>
      </div>
    </section>
  )
}
