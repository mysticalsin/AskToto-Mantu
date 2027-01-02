import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import type { BriefInput } from '../../lib/briefTarget'
import { dueText, shortDate } from '../../lib/dates'
import { buildBrief } from '../../lib/opportunity/briefing'
import type { Commitment } from '../../types/data'
import { Source } from '../Source'
import { CoverageNote, EmptyNote, EvidenceLine, Pill, SectionTitle } from './parts'
import { card } from './style'

const MAX_QUESTIONS = 3

function Promises({ title, items, named }: { title: string; items: Commitment[]; named?: boolean }) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wide text-white/60">{title}</div>
      {items.length === 0 ? (
        <p className="text-xs text-white/60">Nothing open.</p>
      ) : (
        <ul className="mt-1 space-y-2">
          {items.map((c) => (
            <li key={`${c.text}|${c.date}`} className="text-sm text-white/85">
              {c.text}
              <span className="text-white/60">
                {named && !/^them$/i.test(c.by) && ` · ${c.by}`}
                {c.due_hint && ` · ${dueText(c.due_hint, c.date, undefined, c.text)}`}
              </span>
              <Source file={c.meeting} date={c.date} quote={c.quote} said={c.text} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * A pre-call brief for what was picked: what is still open, what was promised, who matters (by role) and at most
 * three questions the gaps suggest. Built from evidence only; each question says why it is suggested.
 */
export function PreCallBrief({ input, onDeal, onClose }: { input: BriefInput; onDeal: (bid: string) => void; onClose: () => void }) {
  const { deal, calls, contacts, choices } = input
  const brief = useMemo(() => buildBrief(deal, calls, contacts), [deal, calls, contacts])
  const questions = brief.questions.slice(0, MAX_QUESTIONS)

  return (
    <section className={card} aria-label="Pre-call brief">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold text-white/95">{brief.dealName}</h2>
        <span className="text-sm text-white/60">
          {[brief.account !== brief.dealName && brief.account, brief.lastCall && `last call ${shortDate(brief.lastCall.date)}`]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {choices.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-white/60">
            Deal
            <select
              value={deal.bid_id}
              onChange={(e) => onDeal(e.target.value)}
              className="rounded-md border border-white/10 bg-[var(--color-mantu-surface-2)] px-2 py-1 text-xs text-white/85"
            >
              {choices.map((d) => (
                <option key={d.bid} value={d.bid}>{d.name}</option>
              ))}
            </select>
          </label>
        )}
        <span className="ml-auto flex items-center gap-3">
          {deal.bid_id && (
            <Link to={`/deals?bid=${deal.bid_id}`} className="text-sm text-mantu-light hover:underline">Open deal</Link>
          )}
          <button type="button" onClick={onClose} className="rounded-md border border-white/15 bg-white/5 px-3 py-1 text-xs font-semibold text-white/85 hover:bg-white/10">
            Close
          </button>
        </span>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        <div className="space-y-3">
          <SectionTitle>Promises</SectionTitle>
          <Promises title="You promised" items={brief.yourCommitments} />
          <Promises title="They promised" items={brief.theirCommitments} named />
        </div>
        <div>
          <SectionTitle>Open objections</SectionTitle>
          {brief.analysedCalls === 0 ? (
            <EmptyNote>No call here has been analysed yet, so objections and roles are not known.</EmptyNote>
          ) : brief.openObjections.length === 0 ? (
            <EmptyNote>No objection is still open in the analysed calls.</EmptyNote>
          ) : (
            <ul className="space-y-3">
              {brief.openObjections.map((o) => (
                <li key={o.category}>
                  <div className="flex items-center gap-2 text-sm text-white/85">{o.objection}<Pill tone={o.status === 'open' ? 'bad' : 'warn'}>{o.status === 'open' ? 'Open' : 'Partly resolved'}</Pill></div>
                  <EvidenceLine evidence={o.evidence} said={o.objection} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <SectionTitle hint="Business roles named on calls, plus other people known at the account.">Stakeholders</SectionTitle>
          {brief.roles.length === 0 && brief.contacts.length === 0 ? (
            <EmptyNote>No stakeholder named yet.</EmptyNote>
          ) : (
            <div className="space-y-3">
              {brief.roles.map((r) => (
                <div key={r.role}>
                  <div className="flex items-center gap-2 text-sm text-white/85">{r.role}<Pill tone={r.stance === 'economic_buyer' ? 'brand' : 'neutral'}>{r.stance.replace(/_/g, ' ')}</Pill></div>
                  <EvidenceLine evidence={r.evidence} />
                </div>
              ))}
              {brief.contacts.length > 0 && (
                <p className="text-xs text-white/60">Also at this account: {brief.contacts.map((c) => (c.role ? `${c.name} (${c.role})` : c.name)).join(', ')}</p>
              )}
            </div>
          )}
        </div>
        {brief.analysedCalls > 0 && (
          <div>
            <SectionTitle hint="From the gaps and open items, not from a model. Each says why.">Questions to ask</SectionTitle>
            {questions.length === 0 ? (
              <EmptyNote>The analysed calls leave no obvious gap.</EmptyNote>
            ) : (
              <ol className="space-y-3">
                {questions.map((q) => (
                  <li key={q.question} className="rounded-lg border border-white/5 bg-black/20 p-3">
                    <p className="text-sm text-white/90">{q.question}</p>
                    <p className="mt-1 text-xs text-white/60">Because: {q.because}</p>
                    {q.evidence && <div className="mt-2"><EvidenceLine evidence={q.evidence} /></div>}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
      {brief.analysedCalls > 0 && <div className="mt-3"><CoverageNote calls={calls} /></div>}
    </section>
  )
}
