import { useEffect, useState } from 'react'
import { citation, type BriefEmpty, type BriefFact, type CoachBrief } from '@shared/live-coach/brief'
import { citationOf, type IntelBrief } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { useCoachBrief, type CoachBriefApi } from '../../lib/live-coach/use-coach-brief'

const BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[13px] font-medium text-[color:var(--color-ink)] hover:bg-white/15'
const LINE = 'text-[13px] text-[color:var(--color-ink)]'
const QUIET = 'text-[color:var(--color-ink-2)]'

const copy = LIVE_COACH_COPY.brief

const refreshedAt = (ms: number): string =>
  copy.refreshed.replace('{time}', new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))

/** One line of the brief: the fact, then where it came from. The last meeting shows only its citation. */
function factRow(key: string, fact: BriefFact, showText = true): JSX.Element {
  return (
    <li key={key} className={LINE}>
      {showText ? `${fact.text} ` : ''}
      <span className={QUIET}>{citation(fact)}</span>
    </li>
  )
}

function section(title: string, rows: JSX.Element[]): JSX.Element | null {
  if (rows.length === 0) return null
  return (
    <div key={title} className="flex flex-col gap-1">
      <h3 className={`text-[12px] font-medium ${QUIET}`}>{title}</h3>
      <ul className="flex flex-col gap-1">{rows}</ul>
    </div>
  )
}

/** The company intel: each line is a fact with the source and date it came from. Nothing without one is listed. */
function intelSection(intel: IntelBrief | null | undefined): JSX.Element | null {
  if (!intel || intel.bullets.length === 0) return null
  return section(
    `${copy.companyIntel}: ${intel.company}`,
    intel.bullets.map((b, i) => (
      <li key={`i${i}`} className={LINE} title={b.url}>
        {b.text} <span className={QUIET}>{citationOf(b)}</span>
        {b.tip ? <span className={QUIET}>{` · ${b.tip}`}</span> : null}
      </li>
    ))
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
      <p className={`text-[12px] ${QUIET}`}>
        {brief.company ? `${brief.company}. ` : ''}
        {refreshedAt(brief.refreshedAtMs)}
      </p>
      {section(copy.lastMeeting, last ? [factRow('last', last, last.text !== last.source)] : [])}
      {section(
        copy.youOwe,
        you.map((c, i) => factRow(`y${i}`, c.fact))
      )}
      {section(
        copy.theyOwe,
        them.map((c, i) => factRow(`t${i}`, c.fact))
      )}
      {section(
        copy.othersOwe,
        others.map((c, i) => factRow(`x${i}`, c.fact))
      )}
      {section(
        copy.people,
        brief.people.map((p, i) => (
          <li key={`p${i}`} className={LINE}>
            {p.role ? `${p.name}, ${p.role}` : p.name}
          </li>
        ))
      )}
      {section(
        copy.objections,
        brief.objections.map((o, i) => factRow(`o${i}`, o))
      )}
      {section(
        copy.news,
        brief.news.map((n, i) => factRow(`n${i}`, n))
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

/** An empty brief says the title, time and company when those are known, and nothing invented. */
function emptyLine(result: BriefEmpty): string {
  const title = result.title?.trim() ?? ''
  const company = result.company?.trim() ?? ''
  const when =
    typeof result.startMs === 'number' && Number.isFinite(result.startMs)
      ? new Date(result.startMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : ''
  const head = [title, company && company !== title ? company : '', when].filter((part) => part.length > 0)
  if (head.length === 0) return copy.empty
  return `${head.join('. ')}. ${copy.emptyRest}`
}

/**
 * The pre-meeting recap. Closed it is one small button; it opens on a click or five minutes before the next meeting.
 * The mount renders it only while no call is live, so it never shows during one.
 */
export function CoachBriefCard(): JSX.Element {
  return CoachBriefView({ brief: useCoachBrief() })
}

/** The same card drawn from a brief the caller holds, as in the edge window, where the overlay does the asking. */
export function CoachBriefView({ brief }: { brief: CoachBriefApi }): JSX.Element {
  const slow = useSlowLoading(brief.shown && (brief.loading || brief.result === null))
  if (!brief.shown) {
    return (
      <section aria-label={copy.title} className="no-drag flex w-full px-1">
        <button type="button" onClick={brief.open} className={BUTTON}>
          {copy.open}
        </button>
      </section>
    )
  }
  const { result } = brief
  return (
    <section aria-label={copy.title} className="no-drag flex w-full flex-col gap-2 px-1">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium text-[color:var(--color-ink)]">{copy.title}</h2>
        <div className="flex gap-2">
          <button type="button" onClick={brief.refresh} className={BUTTON}>
            {copy.refresh}
          </button>
          <button type="button" onClick={brief.close} className={BUTTON}>
            {copy.close}
          </button>
        </div>
      </div>
      {brief.loading || result === null ? (
        <p aria-live="polite" className={`${LINE} ${QUIET}`}>
          {slow ? copy.loadingSlow : copy.loading}
        </p>
      ) : result.kind === 'ready' ? (
        briefBody(result.brief)
      ) : (
        <p className={`${LINE} ${QUIET}`}>{result.kind === 'empty' ? emptyLine(result) : copy.unavailable}</p>
      )}
      {intelSection(brief.intel)}
    </section>
  )
}
