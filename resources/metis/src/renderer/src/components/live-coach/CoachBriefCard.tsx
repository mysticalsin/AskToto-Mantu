import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { citation, type BriefFact, type CoachBrief } from '@shared/live-coach/brief'
import { citationOf, type IntelBrief } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { safeHref } from '@shared/safe-url'
import { useCoachBrief, type CoachBriefApi } from '../../lib/live-coach/use-coach-brief'

const BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1 text-[12px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)]'
const LINE = 'text-[12px] leading-relaxed text-[color:var(--color-ink)]'
const QUIET = 'text-[color:var(--color-ink-2)]'
const SECTION_CARD =
  'flex flex-col gap-1.5 rounded-[10px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2'
const SECTION_HEADING = 'text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-3)]'
const CITATION_PILL =
  'inline-block rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-1.5 py-px text-[11px] text-[color:var(--color-ink-3)]'
const CITATION_LINK =
  'no-drag cl-focus inline-flex items-center gap-0.5 rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-1.5 py-px text-[11px] text-[color:var(--color-ink-2)] transition-colors hover:border-[var(--color-hair-strong)] hover:text-[color:var(--color-ink)]'

const copy = LIVE_COACH_COPY.brief

const refreshedAt = (ms: number): string =>
  copy.refreshed.replace('{time}', new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))

type RowTone = 'plain' | 'you' | 'other'

/** One line of the brief: the fact, then where it came from. The last meeting shows only its citation. */
function factRow(key: string, fact: BriefFact, showText = true, tone: RowTone = 'plain'): JSX.Element {
  const accent =
    tone === 'you'
      ? 'border-l-2 border-[var(--color-accent-2)] pl-2'
      : tone === 'other'
        ? 'border-l-2 border-[var(--color-warn)] pl-2'
        : ''
  return (
    <li key={key} className={`${LINE} ${accent}`.trim()}>
      {showText ? `${fact.text} ` : ''}
      <span className={CITATION_PILL}>{citation(fact)}</span>
    </li>
  )
}

function section(title: string, rows: JSX.Element[], listClass = 'flex flex-col gap-1.5'): JSX.Element | null {
  if (rows.length === 0) return null
  return (
    <div key={title} className={SECTION_CARD}>
      <h3 className={SECTION_HEADING}>{title}</h3>
      <ul className={`m-0 list-none p-0 ${listClass}`}>{rows}</ul>
    </div>
  )
}

/** The company intel: each line is a fact with the source and date it came from. Nothing without one is listed. */
function intelSection(intel: IntelBrief | null | undefined): JSX.Element | null {
  if (!intel || intel.bullets.length === 0) return null
  const sourceCount = new Set(intel.bullets.map((b) => b.sourceName)).size
  const countLabel = sourceCount === 1 ? '1 source' : `${sourceCount} sources`
  return (
    <div key={`intel:${intel.company}`} className={SECTION_CARD} data-coach-brief-intel>
      <div className="flex items-center justify-between gap-2">
        <h3 className={SECTION_HEADING}>{`${copy.companyIntel}: ${intel.company}`}</h3>
        <span
          data-intel-source-count
          className="rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-1.5 py-px text-[10px] font-medium tabular-nums text-[color:var(--color-ink-3)]"
        >
          {countLabel}
        </span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {intel.bullets.map((b, i) => {
          const href = safeHref(b.url)
          const label = citationOf(b)
          return (
            <li key={`i${i}`} className={LINE} title={b.url}>
              {b.text}{' '}
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-intel-citation-link
                  aria-label={`Open ${label}`}
                  onClick={(e) => e.stopPropagation()}
                  className={CITATION_LINK}
                >
                  <span>{label}</span>
                  <ExternalLink size={10} aria-hidden="true" />
                </a>
              ) : (
                <span className={CITATION_PILL}>{label}</span>
              )}
              {b.tip ? <span className={QUIET}>{` · ${b.tip}`}</span> : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** True once the brief has been building for a few seconds, so the slower line that says when it will stop can show. */
function useSlowLoading(active: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!active) return undefined
    const timer = setTimeout(() => setSlow(true), 3_000)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [active])
  return slow
}

function briefBody(brief: CoachBrief): JSX.Element {
  const you = brief.commitments.filter((c) => c.by === 'you')
  const them = brief.commitments.filter((c) => c.by === 'them')
  const others = brief.commitments.filter((c) => c.by === 'other')
  const last = brief.lastMeeting
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] font-medium text-[color:var(--color-ink-3)]">
        {brief.company ? `${brief.company}. ` : ''}
        {refreshedAt(brief.refreshedAtMs)}
      </p>
      {section(copy.lastMeeting, last ? [factRow('last', last, last.text !== last.source)] : [])}
      {section(
        copy.youOwe,
        you.map((c, i) => factRow(`y${i}`, c.fact, true, 'you'))
      )}
      {section(
        copy.theyOwe,
        them.map((c, i) => factRow(`t${i}`, c.fact, true, 'other'))
      )}
      {section(
        copy.othersOwe,
        others.map((c, i) => factRow(`x${i}`, c.fact, true, 'other'))
      )}
      {section(
        copy.people,
        brief.people.map((p, i) => (
          <li
            key={`p${i}`}
            className="inline-flex max-w-full items-center rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2.5 py-0.5 text-[12px] text-[color:var(--color-ink)]"
          >
            <span className="truncate font-medium">{p.name}</span>
            {p.role ? <span className="truncate text-[color:var(--color-ink-3)]">{`, ${p.role}`}</span> : null}
          </li>
        )),
        'flex flex-wrap gap-1.5'
      )}
      {section(
        copy.objections,
        brief.objections.map((o, i) => factRow(`o${i}`, o))
      )}
      {section(
        copy.questions,
        brief.questions.map((q, i) => (
          <li key={`q${i}`} className={LINE}>
            {q}
          </li>
        ))
      )}
    </div>
  )
}

/**
 * The pre-call brief. Closed it is one small button; it opens on a click or ten minutes before the next meeting. The
 * mount renders it only while no call is live, so it never shows during one.
 */
export function CoachBriefCard(): JSX.Element {
  return CoachBriefView({ brief: useCoachBrief() })
}

/** The same card drawn from a brief the caller holds, as in the edge window, where the overlay does the asking. */
export function CoachBriefView({ brief }: { brief: CoachBriefApi }): JSX.Element {
  const slow = useSlowLoading(brief.shown && (brief.loading || brief.result === null))
  if (!brief.shown) {
    return (
      <section aria-label={copy.title} className="no-drag flex w-full px-0.5">
        <button type="button" onClick={brief.open} className={BUTTON}>
          {copy.open}
        </button>
      </section>
    )
  }
  const { result } = brief
  return (
    <section aria-label={copy.title} className="no-drag flex w-full flex-col gap-2.5 px-0.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold tracking-tight text-[color:var(--color-ink)]">{copy.title}</h2>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={brief.refresh} className={BUTTON}>
            {copy.refresh}
          </button>
          <button type="button" onClick={brief.close} className={BUTTON}>
            {copy.close}
          </button>
        </div>
      </div>
      {brief.loading || result === null ? (
        <p aria-live="polite" className={`${SECTION_CARD} ${LINE} ${QUIET}`}>
          {slow ? copy.loadingSlow : copy.loading}
        </p>
      ) : result.kind === 'ready' ? (
        briefBody(result.brief)
      ) : (
        <p className={`${SECTION_CARD} ${LINE} ${QUIET}`}>
          {result.kind === 'empty' ? copy.empty : copy.unavailable}
        </p>
      )}
      {intelSection(brief.intel)}
    </section>
  )
}
