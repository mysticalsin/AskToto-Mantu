import { useMemo, useState } from 'react'
import type { Deal, Account } from '../../types/data'
import { MIN_CLOSED_DEALS, portfolioPatterns } from '../../lib/opportunity/patterns'
import type { CallInsight } from '../../lib/opportunity/types'
import { CoverageNote, EmptyNote, EvidenceLine, Pill, SectionTitle } from './parts'
import { OpensMeeting } from '../Source'
import { card, pct } from './style'

/** Cross-deal patterns: what wins and loses, which objections precede losses, and who you meet on the way. */
export function PortfolioPatterns({ deals, calls, accounts }: { deals: readonly Deal[]; calls: readonly CallInsight[]; accounts: readonly Account[] }) {
  const p = useMemo(() => portfolioPatterns(deals, calls, accounts), [deals, calls, accounts])
  const [open, setOpen] = useState(false)
  const sales = calls.filter((c) => c.category === 'sales')
  return (
    <section className={`${card} mt-6`} aria-label="Win and loss patterns">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex items-center gap-2 text-left">
          <h2 className="text-lg font-semibold text-white/90">Win and loss patterns</h2>
          <span className="text-xs font-medium text-mantu-light">{open ? 'Hide' : 'Show'}</span>
        </button>
        <div className="flex items-center gap-2 text-xs text-white/60">
          <Pill tone="good">{p.outcomes.won} won</Pill>
          <Pill tone="bad">{p.outcomes.lost} lost</Pill>
          <Pill>{p.outcomes.open} open</Pill>
        </div>
      </div>
      {p.lowData && (
        <p className="mt-2 text-xs leading-relaxed text-amber-200/80" role="status">
          Only {p.closed} closed deal{p.closed === 1 ? '' : 's'} (a deal counts as won or lost once you mark it). Patterns need at least {MIN_CLOSED_DEALS}; what follows is anecdote, not a finding.
        </p>
      )}
      {open && (
        <div className="mt-5 space-y-6">
          <CoverageNote calls={sales} />

          <div>
            <SectionTitle hint="Share of closed deals that raised the objection and were lost. Won deals show how it was handled.">Objections and outcomes</SectionTitle>
            {p.objections.length === 0 ? (
              <EmptyNote>No objection has been recorded in an analysed sales call yet.</EmptyNote>
            ) : (
              <ul className="space-y-3">
                {p.objections.map((o) => (
                  <li key={o.category} className="rounded-lg border border-white/5 bg-black/20 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium capitalize text-white/85">{o.category}</span>
                      <Pill>{o.deals} deal{o.deals === 1 ? '' : 's'}</Pill>
                      <Pill tone="bad">{o.dealsLost} lost</Pill>
                      <Pill tone="good">{o.dealsWon} won</Pill>
                      <span className="text-xs tabular-nums text-white/60">{o.lossRate === null ? 'No closed deal raised it yet' : `${pct(o.lossRate)} of closed deals that raised it were lost`}</span>
                    </div>
                    {o.handledInWins.length > 0 && (
                      <div className="mt-2 space-y-2">
                        <div className="text-xs font-semibold uppercase tracking-wide text-emerald-300">How it was handled in a won deal</div>
                        {o.handledInWins.map((h) => (
                          <div key={h.evidence.meeting + h.response}>
                            <p className="text-xs text-white/65">{h.response}</p>
                            <EvidenceLine evidence={h.evidence} said={h.response} />
                          </div>
                        ))}
                      </div>
                    )}
                    {o.raisedInLosses.length > 0 && (
                      <div className="mt-2 space-y-2">
                        <div className="text-xs font-semibold uppercase tracking-wide text-rose-300">As raised in a lost deal</div>
                        {o.raisedInLosses.slice(0, 2).map((e) => (
                          <EvidenceLine key={e.meeting + e.quote} evidence={e} />
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <SectionTitle>Competitors</SectionTitle>
            {p.competitors.length === 0 ? (
              <EmptyNote>No competitor has been named in an analysed sales call yet.</EmptyNote>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Competitor frequency and deal outcomes</caption>
                  <thead className="text-white/60">
                    <tr>
                      <th scope="col" className="py-1.5 pr-3 font-medium">Competitor</th>
                      <th scope="col" className="px-3 font-medium">Calls</th>
                      <th scope="col" className="px-3 font-medium">Deals</th>
                      <th scope="col" className="px-3 font-medium">Won</th>
                      <th scope="col" className="px-3 font-medium">Lost</th>
                      <th scope="col" className="px-3 font-medium">Open</th>
                      <th scope="col" className="pl-3 font-medium">Seen as</th>
                    </tr>
                  </thead>
                  <tbody className="text-white/75 tabular-nums">
                    {p.competitors.map((c) => (
                      <tr key={c.name} className="border-t border-white/5">
                        <th scope="row" className="py-2 pr-3 text-left font-medium text-white/85"><OpensMeeting file={c.evidence[0]?.meeting} passage={c.evidence[0]?.quote}>{c.name}</OpensMeeting></th>
                        <td className="px-3">{c.calls}</td>
                        <td className="px-3">{c.deals}</td>
                        <td className="px-3">{c.dealsWon}</td>
                        <td className="px-3">{c.dealsLost}</td>
                        <td className="px-3">{c.dealsOpen}</td>
                        <td className="pl-3 text-white/60">{Object.entries(c.positions).map(([k, n]) => `${k} ×${n}`).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <ReasonList title="Why you win" tone="text-emerald-300" reasons={p.winReasons} empty="No win reason recorded yet. Reasons come from accounts you have marked won." />
            <ReasonList title="Why you lose" tone="text-rose-300" reasons={p.lossReasons} empty="No loss reason recorded yet. Reasons come from accounts you have marked lost." />
          </div>
        </div>
      )}
    </section>
  )
}

function ReasonList({ title, tone, reasons, empty }: { title: string; tone: string; reasons: ReturnType<typeof portfolioPatterns>['winReasons']; empty: string }) {
  return (
    <div>
      <div className={`mb-2 text-xs font-semibold uppercase tracking-wide ${tone}`}>{title}</div>
      {reasons.length === 0 ? (
        <EmptyNote>{empty}</EmptyNote>
      ) : (
        <ul className="space-y-3">
          {reasons.slice(0, 6).map((r) => (
            <li key={r.account + r.statement}>
              <p className="text-sm text-white/80">
                {r.statement} <span className="text-xs text-white/60">· {r.account}</span>
              </p>
              <EvidenceLine evidence={r.evidence} said={r.statement} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
