import { useMemo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { DashboardData } from '../../types/data'
import { buildBrief } from '../../lib/opportunity/briefing'
import { slug } from '../../lib/slug'
import { CoverageNote, EmptyNote, EvidenceLine, Pill, SectionTitle } from './parts'
import { card } from './style'

/**
 * A pre-call brief for one open deal: what is still open, what was promised, who matters (by role) and the questions
 * the gaps in the picture suggest. Built from evidence only; each question says why it is suggested.
 */
export function PreCallBrief({ data }: { data: DashboardData }) {
  const [params, setParams] = useSearchParams()
  const open = useMemo(() => data.deals.filter((d) => d.outcome === 'open'), [data.deals])
  const calls = useMemo(() => data.calls ?? [], [data.calls])
  const wanted = params.get('brief')
  const deal = open.find((d) => d.bid_id === wanted) ?? open[0]
  const brief = useMemo(() => {
    if (!deal) return null
    const mine = calls.filter((c) => c.dealBid === deal.bid_id)
    const contacts = data.people.filter((p) => p.account && slug(p.account) === slug(deal.account)).map((p) => ({ name: p.name, role: p.role }))
    return buildBrief(deal, mine, contacts)
  }, [deal, calls, data.people])

  return (
    <section className={`${card} mb-8`} aria-label="Pre-call brief">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white/95">Before your next call</h2>
          <p className="mt-0.5 text-xs text-white/45">Open items, promises, who decides and what to ask, from your earlier calls.</p>
        </div>
        {open.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-white/50">
            Deal
            <select
              value={deal?.bid_id ?? ''}
              onChange={(e) => setParams((p) => ({ ...Object.fromEntries(p), brief: e.target.value }), { replace: true })}
              className="rounded-md border border-white/10 bg-[var(--color-mantu-surface-2)] px-2 py-1 text-xs text-white/80"
            >
              {open.map((d) => (
                <option key={d.bid_id} value={d.bid_id}>{d.display_name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {!deal || !brief ? (
        <div className="mt-4">
          <EmptyNote>No open deal yet. A brief appears for each open deal once a sales call names one.</EmptyNote>
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-sm text-white/80">
            <Link to={`/deals?bid=${deal.bid_id}`} className="font-medium text-mantu-light hover:underline">{brief.dealName}</Link>
            <span className="text-white/40">· {brief.account}</span>
            {brief.lastCall && <span className="text-xs text-white/40">· last call {brief.lastCall.date}</span>}
          </div>
          {brief.analysedCalls === 0 ? (
            <EmptyNote>
              None of this deal&rsquo;s {brief.totalCalls} call{brief.totalCalls === 1 ? '' : 's'} has been analysed yet, so there is no brief to build. Calls recorded before the opportunity analysis existed are analysed when they are re-indexed.
            </EmptyNote>
          ) : (
            <>
              <CoverageNote calls={calls.filter((c) => c.dealBid === deal.bid_id)} />
              <div className="grid gap-5 lg:grid-cols-2">
                <div>
                  <SectionTitle>Open objections</SectionTitle>
                  {brief.openObjections.length === 0 ? (
                    <EmptyNote>No objection is still open in the analysed calls.</EmptyNote>
                  ) : (
                    <ul className="space-y-3">
                      {brief.openObjections.map((o) => (
                        <li key={o.category}>
                          <div className="flex items-center gap-2 text-sm text-white/85">{o.objection}<Pill tone={o.status === 'open' ? 'bad' : 'warn'}>{o.status === 'open' ? 'Open' : 'Partly resolved'}</Pill></div>
                          <EvidenceLine evidence={o.evidence} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <SectionTitle>Commitments</SectionTitle>
                  <div className="space-y-3 text-sm">
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-white/45">You promised</div>
                      {brief.yourCommitments.length === 0 ? <p className="text-xs text-white/40">Nothing open.</p> : (
                        <ul className="mt-1 space-y-1">{brief.yourCommitments.map((c) => <li key={c.text + c.date} className="text-white/80" title={c.quote}>{c.text}{c.due_hint && <span className="text-white/40"> · {c.due_hint}</span>}</li>)}</ul>
                      )}
                    </div>
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-white/45">They promised</div>
                      {brief.theirCommitments.length === 0 ? <p className="text-xs text-white/40">Nothing open.</p> : (
                        <ul className="mt-1 space-y-1">{brief.theirCommitments.map((c) => <li key={c.text + c.date} className="text-white/80" title={c.quote}>{c.text}<span className="text-white/40"> · {c.by}{c.due_hint && `, ${c.due_hint}`}</span></li>)}</ul>
                      )}
                    </div>
                  </div>
                </div>
                <div>
                  <SectionTitle hint="Business roles named on calls, plus contacts already mapped to the account.">Stakeholders</SectionTitle>
                  {brief.roles.length === 0 && brief.contacts.length === 0 ? (
                    <EmptyNote>{brief.pictureAttempted ? 'No stakeholder named yet.' : 'Stakeholders were not analysed (reduced on-device pass).'}</EmptyNote>
                  ) : (
                    <div className="space-y-3">
                      {brief.roles.map((r) => (
                        <div key={r.role}>
                          <div className="flex items-center gap-2 text-sm text-white/85">{r.role}<Pill tone={r.stance === 'economic_buyer' ? 'brand' : 'neutral'}>{r.stance.replace(/_/g, ' ')}</Pill></div>
                          <EvidenceLine evidence={r.evidence} />
                        </div>
                      ))}
                      {brief.contacts.length > 0 && (
                        <p className="text-xs text-white/55">Mapped contacts: {brief.contacts.map((c) => (c.role ? `${c.name} (${c.role})` : c.name)).join(', ')}</p>
                      )}
                    </div>
                  )}
                </div>
                <div>
                  <SectionTitle hint="Suggested from the gaps and open items, not from a model. Each says why.">Questions to ask</SectionTitle>
                  {brief.questions.length === 0 ? (
                    <EmptyNote>Nothing to suggest: the analysed calls leave no obvious gap.</EmptyNote>
                  ) : (
                    <ol className="space-y-3">
                      {brief.questions.map((q) => (
                        <li key={q.question} className="rounded-lg border border-white/5 bg-black/20 p-3">
                          <p className="text-sm text-white/90">{q.question}</p>
                          <p className="mt-1 text-[11px] text-white/45">Because: {q.because}</p>
                          {q.evidence && <div className="mt-2"><EvidenceLine evidence={q.evidence} /></div>}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
