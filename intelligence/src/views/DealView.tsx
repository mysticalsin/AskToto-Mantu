import { memo, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Commitment, DashboardData, GraphNode, Grounding, MeetingRef } from '../types/data'
import { isAnalysed, type CallInsight } from '../lib/opportunity/types'
import { EntityList } from '../components/EntityList'
import { lastMet } from '../lib/today'
import {
  bandColor,
  bandLabel,
  categoryLabel,
  fmtAmount,
  groundingColor,
  groundingLabel,
  outcomeLabel,
} from '../lib/format'
import { ledgerTotals } from '../lib/ledgerstats'
import { slug } from '../lib/slug'
import { dueText, shortDate } from '../lib/dates'
import { OpensMeeting, repeats, Source } from '../components/Source'
import { EmptyState } from '../components/EmptyState'
import { Timeline } from '../components/Timeline'
import { AcceptSuggestion } from '../components/AcceptSuggestion'
import { DealIntelligence } from '../components/opportunity/DealIntelligence'
import { PortfolioPatterns } from '../components/opportunity/PortfolioPatterns'

const EMPTY_CALLS: readonly CallInsight[] = []
const EMPTY_MEETINGS: MeetingRef[] = []

interface Props {
  data: DashboardData
}

// Internal-only calls (prep, dry-runs, debriefs) are deliberately never graded as if they were client
// interactions — 'not-applicable' is a real, expected value, not a missing one.
const gradeColor: Record<string, string> = {
  good: 'var(--color-band-positive)',
  mixed: 'var(--color-band-stalled)',
  concerning: 'var(--color-band-negative)',
  'not-applicable': 'rgba(255,255,255,0.28)',
}
const gradeGlyph: Record<string, string> = {
  good: '✓',
  mixed: '~',
  concerning: '!',
  'not-applicable': '–',
}

// Humanized labels for the brain's velocity-signal vocabulary (deal.velocity.signal).
const velocityLabel: Record<string, string> = {
  'hard-calendar-gate': 'Tied to a fixed date',
  'soft-organizational-gate': 'Waits on their internal approval',
  'no-hard-date-found': 'No fixed date said',
}

// Same chip language as StanceTag below — open/kept/broken commitment status.
const commitmentStatusStyle: Record<string, string> = {
  open: 'bg-amber-500/15 text-amber-300',
  kept: 'bg-emerald-500/15 text-emerald-300',
  broken: 'bg-rose-500/15 text-rose-300',
}

// Deep-link contract: `account:<slug>` / `person:<slug>` match the id convention minted at ingest
// (src/main/brain/ingest.ts) and carried through unchanged in account_graph.nodes — only link when
// that exact node exists, otherwise a mention stays the plain text it is today. 'you'/'them' are the
// ledger's own sentinels for the rep and the counterparty, never real people to link to.
const MENTION_SENTINELS = new Set(['you', 'them'])

function personNodeId(name: string | null | undefined): string | null {
  const trimmed = name?.trim()
  if (!trimmed || MENTION_SENTINELS.has(trimmed.toLowerCase())) return null
  return `person:${slug(trimmed)}`
}

function accountNodeId(name: string | null | undefined): string | null {
  const trimmed = name?.trim()
  if (!trimmed) return null
  return `account:${slug(trimmed)}`
}

interface DealRisk {
  score: number
  reasons: string[]
}

// Signals the chip row doesn't already show via its win-likelihood dot: the account_graph's own read
// on this deal's relationship health (freshness/single-threaded, from goingCold's build-time analysis)
// plus the commitment ledger's broken-promise count. A clean deal with none of these fires no badge.
function dealRisk(commitments: Commitment[], node: GraphNode | undefined): DealRisk {
  const broken = ledgerTotals(commitments).broken
  let score = 0
  const reasons: string[] = []
  if (node?.freshness === 'cold' || node?.freshness === 'cooling') {
    score += node.freshness === 'cold' ? 3 : 1
    reasons.push(`No meeting for ${node.days_quiet} days`)
  }
  if (node?.single_threaded) {
    score += 2
    reasons.push('One contact only')
  }
  if (broken > 0) {
    score += broken * 2
    reasons.push(`${broken} promise${broken > 1 ? 's' : ''} not kept`)
  }
  return { score, reasons }
}

export const DealView = memo(function DealView({ data }: Props) {
  const [params, setParams] = useSearchParams()
  const bidParam = params.get('bid')
  const [selected, setSelected] = useState(bidParam ?? '')
  const now = Math.floor(Date.now() / 60_000) * 60_000
  const calls = data.calls ?? EMPTY_CALLS

  useEffect(() => {
    if (bidParam && bidParam !== selected) {
      setSelected(bidParam)
    } else if (
      !bidParam &&
      selected &&
      !data.deals.some((d) => d.bid_id === selected || slug(d.display_name) === selected)
    ) {
      setSelected('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bidParam, data.deals])

  // The list is risk-first: join each deal to its own account_graph node (by type + bid_id) for the
  // relationship-health signals, score it alongside its broken-commitment count, and put the deal that
  // most needs attention at the top, so no separate screen required to find it.
  const rankedDeals = useMemo(() => {
    const dealNodeByBidId = new Map<string, GraphNode>()
    for (const n of data.account_graph.nodes) {
      if (n.type === 'deal' && n.bid_id) dealNodeByBidId.set(n.bid_id, n)
    }
    return data.deals
      .map((d) => ({ deal: d, risk: dealRisk(d.commitments ?? [], dealNodeByBidId.get(d.bid_id)) }))
      .sort((a, b) => b.risk.score - a.risk.score)
  }, [data.deals, data.account_graph.nodes])

  // Nothing named yet: show the top of the list.
  const wanted = selected || (rankedDeals[0]?.deal.bid_id ?? '')
  const deal = useMemo(
    () => data.deals.find((d) => d.bid_id === wanted || slug(d.display_name) === wanted),
    [data.deals, wanted],
  )

  // Real node ids from the same graph the Relationships tab renders — a mention only becomes a link
  // when a matching node genuinely exists. Also map display-name slugs to canonical node ids so
  // renamed accounts and people stay linkable.
  const { graphNodeIds, accountNodeByKey, personNodeByKey } = useMemo(() => {
    const ids = new Set(data.account_graph.nodes.map((n) => n.id))
    const accMap = new Map<string, string>()
    const pplMap = new Map<string, string>()
    for (const a of data.accounts) {
      const id = `account:${a.slug}`
      accMap.set(a.slug, id)
      const ns = slug(a.name)
      if (ns && !accMap.has(ns)) accMap.set(ns, id)
    }
    for (const p of data.people) {
      const id = `person:${p.slug}`
      pplMap.set(p.slug, id)
      const ns = slug(p.name)
      if (ns && !pplMap.has(ns)) pplMap.set(ns, id)
    }
    for (const n of data.account_graph.nodes) {
      if (n.type === 'account') {
        const bare = n.id.replace(/^account:/, '')
        if (!accMap.has(bare)) accMap.set(bare, n.id)
        const ls = slug(n.label)
        if (ls && !accMap.has(ls)) accMap.set(ls, n.id)
      } else if (n.type === 'person') {
        const bare = n.id.replace(/^person:/, '')
        if (!pplMap.has(bare)) pplMap.set(bare, n.id)
        const ls = slug(n.label)
        if (ls && !pplMap.has(ls)) pplMap.set(ls, n.id)
      }
    }
    return { graphNodeIds: ids, accountNodeByKey: accMap, personNodeByKey: pplMap }
  }, [data.account_graph.nodes, data.accounts, data.people])

  const resolveAccountNodeId = (name: string | null | undefined): string | null => {
    const trimmed = name?.trim()
    if (!trimmed) return null
    const s = slug(trimmed)
    return accountNodeByKey.get(s) ?? accountNodeId(trimmed)
  }

  const resolvePersonNodeId = (name: string | null | undefined): string | null => {
    const trimmed = name?.trim()
    if (!trimmed || MENTION_SENTINELS.has(trimmed.toLowerCase())) return null
    const s = slug(trimmed)
    return personNodeByKey.get(s) ?? personNodeId(trimmed)
  }

  function selectDeal(bidId: string) {
    setSelected(bidId)
    setParams({ bid: bidId })
  }

  if (!deal) {
    // Deep-link to a bid_id that no longer exists (renamed/merged deal, stale bookmark) is a different
    // case from a genuinely empty brain — the old `?? data.deals[0]` silently showed the WRONG deal instead.
    if (bidParam && data.deals.length > 0) {
      return (
        <div className="mx-auto max-w-7xl px-6 py-8">
          <h1 className="text-2xl font-semibold text-white/95">Deals</h1>
          <div className="mt-6 rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-6 text-sm text-white/60">
            No deal named &ldquo;{bidParam}&rdquo;. It may have been renamed or merged. {' '}
            <button
              onClick={() => selectDeal(data.deals[0].bid_id)}
              className="text-mantu-light hover:underline"
            >
              Go to {data.deals[0].display_name}
            </button>
            .
          </div>
        </div>
      )
    }
    return (
      <EmptyState
        title="Deals"
        standfirst="Your deals, from the meetings you recorded."
        headline="No deals mapped yet."
        body="Deals appear here after Métis extracts them from meeting summaries. Record or import meetings that mention opportunities, then click Update Intelligence. An empty list is not fake demo data."
      />
    )
  }

  // Defensive: velocity/commitments are type-required but a real brain record (or a hand-built data.json)
  // can omit them — read them unguarded and one absent field would crash the whole view (now also caught
  // by the route ErrorBoundary, but degrade in place rather than blanking the view).
  const commitments = deal.commitments ?? []
  const analysed = calls.some((c) => c.dealBid === deal.bid_id && c.category === 'sales' && isAnalysed(c))
  const commitmentTotals = ledgerTotals(commitments)
  // Open commitments surface first (they need attention); within each group, newest first.
  const sortedCommitments = [...commitments].sort((a, b) => {
    if (a.status === 'open' && b.status !== 'open') return -1
    if (a.status !== 'open' && b.status === 'open') return 1
    return (b.date ?? '').localeCompare(a.date ?? '')
  })

  const accountLinkId = resolveAccountNodeId(deal.account)
  const accountIsLinkable = accountLinkId !== null && graphNodeIds.has(accountLinkId)

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">Deals</h1>
      <div className="mt-4 grid grid-cols-1 items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <EntityList
          label="deals"
          selected={deal.bid_id}
          onSelect={selectDeal}
          items={rankedDeals.map(({ deal: d, risk }) => ({
            id: d.bid_id,
            name: d.display_name,
            meta: [d.account, d.stage, shortDate(lastMet(d)) && `last met ${shortDate(lastMet(d))}`].filter(Boolean).join(' · '),
            reason: risk.reasons[0]
          }))}
        />
        <div key={deal.bid_id} className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-3">
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h2 className="text-lg font-semibold text-white/90">{deal.display_name}</h2>
              <dl className="mt-3 space-y-2 text-sm">
                <Row
                  label="Account"
                  value={deal.account}
                  linkTo={accountIsLinkable ? `/graph?focus=${accountLinkId}` : undefined}
                  linkTitle={accountIsLinkable ? `Open ${deal.account} in Relationships` : undefined}
                />
                {deal.strategic_group && <Row label="Strategic group" value={deal.strategic_group} />}
                <Row label="Sector" value={deal.sector} />
                <Row
                  label="Stage"
                  value={deal.stage}
                  meeting={deal.stage_meeting}
                  extra={
                    deal.field_state?.stage === 'extracted' && (
                      <AcceptSuggestion
                        entityKind="deal"
                        entityId={deal.bid_id}
                        field="stage"
                        expectedValue={deal.field_value?.stage}
                      />
                    )
                  }
                />
                <Row label="Outcome" value={outcomeLabel[deal.outcome]} />
                {deal.amount ? (
                  <Row
                    label="Value"
                    value={fmtAmount(deal.amount.currency, deal.amount.value)}
                    quote={deal.amount.quote || undefined}
                    meeting={deal.amount_meeting}
                  />
                ) : (
                  deal.amount_pending && (
                    <Row
                      label="Value"
                      value={`${fmtAmount(deal.amount_pending.currency, deal.amount_pending.value)} (unconfirmed)`}
                      quote={deal.amount_pending.quote}
                      meeting={deal.amount_meeting}
                      extra={
                        <AcceptSuggestion
                          entityKind="deal"
                          entityId={deal.bid_id}
                          field="amount"
                          expectedValue={deal.field_value?.amount}
                        />
                      }
                    />
                  )
                )}
                {deal.close_date ? (
                  <Row label="Close date" value={shortDate(deal.close_date)} quote={deal.close_date_quote || undefined} meeting={deal.close_date_meeting} />
                ) : (
                  deal.close_date_pending && (
                    <Row
                      label="Close date"
                      value={`${shortDate(deal.close_date_pending.value) || deal.close_date_pending.value} (unconfirmed)`}
                      quote={deal.close_date_pending.quote}
                      meeting={deal.close_date_meeting}
                      extra={
                        <AcceptSuggestion
                          entityKind="deal"
                          entityId={deal.bid_id}
                          field="close_date"
                          expectedValue={deal.field_value?.close_date}
                        />
                      }
                    />
                  )
                )}
                <Row
                  label="Win likelihood"
                  value={
                    deal.win_likelihood_band
                      ? bandLabel[deal.win_likelihood_band]
                      : deal.win_likelihood_band_pending
                        ? `${bandLabel[deal.win_likelihood_band_pending]} (unconfirmed)`
                        : 'Not rated'
                  }
                  quote={deal.win_likelihood_band_pending ? (deal.win_likelihood_band_pending_evidence ?? '') : undefined}
                  dot={deal.win_likelihood_band ? bandColor[deal.win_likelihood_band] : 'rgba(255,255,255,0.28)'}
                  extra={
                    deal.field_state?.win_likelihood_band === 'extracted' && (
                      <AcceptSuggestion
                        entityKind="deal"
                        entityId={deal.bid_id}
                        field="win_likelihood_band"
                        expectedValue={deal.field_value?.win_likelihood_band}
                      />
                    )
                  }
                />
                {deal.band_evidence && (
                  <div className="border-b border-white/5 pb-1.5 text-xs italic text-white/60">
                    Why this rating: &ldquo;{deal.band_evidence}&rdquo;
                    <Source file={deal.band_meeting} quote={deal.band_evidence} />
                  </div>
                )}
                {deal.velocity && (
                  <>
                    <Row
                      label="Timing"
                      value={velocityLabel[deal.velocity.signal] ?? deal.velocity.signal}
                      title={deal.velocity.evidence || undefined}
                      extra={
                        deal.field_state?.velocity === 'extracted' && (
                          <AcceptSuggestion
                            entityKind="deal"
                            entityId={deal.bid_id}
                            field="velocity"
                            expectedValue={deal.field_value?.velocity}
                          />
                        )
                      }
                    />
                    {deal.velocity.evidence && (
                      <div className="text-xs text-white/60">{deal.velocity.evidence}</div>
                    )}
                  </>
                )}
              </dl>
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                Meeting history
              </h3>
              <Timeline meetings={deal.meetings ?? EMPTY_MEETINGS} emptyText="No meetings about this deal yet." />
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-white/60">
                  Commitments
                </h3>
                <span className="text-xs text-white/60">
                  {commitmentTotals.open} open · {commitmentTotals.kept} kept ·{' '}
                  {commitmentTotals.broken} broken
                </span>
              </div>
              <div className="space-y-3">
                {sortedCommitments.map((c, i) => {
                  const byId = resolvePersonNodeId(c.by)
                  const byIsLinkable = byId !== null && graphNodeIds.has(byId)
                  return (
                    <div
                      key={i}
                      className="rounded-lg border border-white/5 bg-black/20 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${commitmentStatusStyle[c.status] ?? ''}`}
                        >
                          {c.status}
                        </span>
                        <Source file={c.meeting} date={c.date} quote={c.quote} said={c.text} showQuote />
                      </div>
                      <p className="mt-1.5 break-words text-xs text-white/80 [overflow-wrap:anywhere]">{c.text}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-white/60">
                        <span>
                          By{' '}
                          {byIsLinkable ? (
                            <Link
                              to={`/graph?focus=${byId}`}
                              title={`Open ${c.by} in Relationships`}
                              className="hover:text-mantu-light hover:underline"
                            >
                              {c.by}
                            </Link>
                          ) : (
                            c.by
                          )}
                        </span>
                        {c.due_hint && <span>· {dueText(c.due_hint, c.date, undefined, c.text)}</span>}
                      </div>
                    </div>
                  )
                })}
                {commitments.length === 0 && (
                  <div className="text-xs text-white/60">
                    No commitments captured on this deal yet.
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                How each call went
              </h3>
              <div className="space-y-3">
                {deal.call_grades.map((cg, i) => (
                  <div key={i} className="flex items-start gap-3">
                    <div
                      className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-xs font-bold text-black/80"
                      style={{ background: gradeColor[cg.grade] }}
                      title={cg.grade}
                    >
                      {gradeGlyph[cg.grade]}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-white/80">
                        <OpensMeeting file={cg.file}>{cg.label}</OpensMeeting>
                        {/* `=== false` on purpose: undefined means the extraction never named an
                            account, which is missing attribution, not proof of an internal call. */}
                        {cg.is_client_facing === false && (
                          <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-xs font-normal uppercase tracking-wide text-white/60">
                            internal
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-white/60">{shortDate(cg.date)}</div>
                      <div className="mt-0.5 text-xs text-white/60">{cg.note}</div>
                    </div>
                  </div>
                ))}
                {deal.call_grades.length === 0 && (
                  <div className="text-xs text-white/60">No call read yet.</div>
                )}
              </div>
            </div>
          </div>

          <div className="xl:col-span-2">
            <div className="mb-6">
              <DealIntelligence deal={deal} calls={calls} now={now} />
            </div>
            {/* With analysed calls the objections and signals above say the same thing, with their words. */}
            {!analysed && (
            <>
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              What was said ({deal.claims.length})
            </h3>
            <div className="space-y-3">
              {deal.claims.map((claim) => {
                const raisedById = resolvePersonNodeId(claim.raised_by)
                const raisedByIsLinkable = raisedById !== null && graphNodeIds.has(raisedById)
                return (
                  <div
                    key={claim.claim_id}
                    className="rounded-lg border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-mantu/20 px-2 py-0.5 text-xs font-semibold uppercase text-mantu-light">
                          {categoryLabel[claim.category]}
                        </span>
                        <StanceTag stance={claim.stance} />
                      </div>
                      <GroundingBadge g={claim.source.grounding} />
                    </div>
                    <p className="mt-2 break-words text-sm text-white/85 [overflow-wrap:anywhere]">{claim.statement}</p>
                    <div className="mt-2 rounded-md bg-black/20 p-2 text-xs text-white/60">
                      <div className="mb-1 flex items-center justify-between">
                        <Source file={claim.source.file} quote={claim.source.quote_or_paraphrase} />
                        {claim.raised_by && (
                          <span className="text-xs">
                            Raised by{' '}
                            {raisedByIsLinkable ? (
                              <Link
                                to={`/graph?focus=${raisedById}`}
                                title={`Open ${claim.raised_by} in Relationships`}
                                className="hover:text-mantu-light hover:underline"
                              >
                                {claim.raised_by}
                              </Link>
                            ) : (
                              claim.raised_by
                            )}
                          </span>
                        )}
                      </div>
                      {repeats(claim.source.quote_or_paraphrase, claim.statement) ? null : claim.source.quoted === false ? (
                        <div className="break-words [overflow-wrap:anywhere]">{claim.source.quote_or_paraphrase}</div>
                      ) : (
                        <div className="break-words italic [overflow-wrap:anywhere]">
                          &ldquo;{claim.source.quote_or_paraphrase}&rdquo;
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
              {deal.claims.length === 0 && (
                <p className="text-xs text-white/60">
                  Nothing noted from the calls of this deal yet.
                </p>
              )}
            </div>
            </>
            )}
          </div>
        </div>
      </div>

      <PortfolioPatterns deals={data.deals} calls={calls} accounts={data.accounts} />
    </div>
  )
})

function Row({
  label,
  value,
  dot,
  title,
  linkTo,
  linkTitle,
  extra,
  quote,
  meeting,
}: {
  label: string
  value: string
  dot?: string
  title?: string
  linkTo?: string
  linkTitle?: string
  // Rendered after the value — the dashboard's Accept-suggestion affordance, when a caller has one.
  extra?: React.ReactNode
  /** The words behind an unconfirmed value: read them before pressing Accept. */
  quote?: string
  meeting?: string
}) {
  return (
    <div className="border-b border-white/5 pb-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <dt className="text-white/60">{label}</dt>
        <dd className="ml-auto flex min-w-0 items-center gap-1.5 text-right font-medium text-white/85 [overflow-wrap:anywhere]" title={title}>
          {dot && <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ background: dot }} />}
          {linkTo ? (
            <Link to={linkTo} title={linkTitle} className="hover:text-mantu-light hover:underline">
              {value}
            </Link>
          ) : (
            value
          )}
        </dd>
      </div>
      {(meeting || quote !== undefined) && <Source file={meeting} quote={quote} showQuote={quote !== undefined} className="mt-1" />}
      {extra && <div className="mt-1 flex justify-end">{extra}</div>}
    </div>
  )
}

function StanceTag({ stance }: { stance: string }) {
  const styles: Record<string, string> = {
    objection: 'bg-rose-500/15 text-rose-300',
    'positive-signal': 'bg-emerald-500/15 text-emerald-300',
    'neutral-observation': 'bg-white/10 text-white/60',
  }
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${styles[stance] ?? ''}`}>
      {stance.replace('-', ' ')}
    </span>
  )
}

function GroundingBadge({ g }: { g: Grounding }) {
  return (
    <div className="flex items-center gap-1 text-xs text-white/60">
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: groundingColor[g] }} />
      {groundingLabel[g]}
    </div>
  )
}
