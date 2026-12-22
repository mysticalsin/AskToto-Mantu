import { memo, useEffect, useMemo, useState } from 'react'
import { UnconfirmedTag } from '../components/UnconfirmedTag'
import { motion, AnimatePresence } from 'framer-motion'
import { Link, useSearchParams } from 'react-router-dom'
import type { DashboardData, MeetingRef } from '../types/data'
import type { CallInsight } from '../lib/opportunity/types'
import { freshnessColor, freshnessLabel } from '../lib/format'
import { slug } from '../lib/slug'
import { Timeline } from '../components/Timeline'
import { AcceptSuggestion } from '../components/AcceptSuggestion'
import { EmptyState } from '../components/EmptyState'
import { DeliveryHealthPanel } from '../components/opportunity/DeliveryHealthPanel'
import { localDay } from '../../../src/shared/brain-decision-labels'
import { DecisionsSection } from '../components/opportunity/DecisionsSection'
import { summarizeAccountDecisions } from '../lib/opportunity/decisions'

const EMPTY_CALLS: readonly CallInsight[] = []
const EMPTY_MEETINGS: MeetingRef[] = []

interface Props {
  data: DashboardData
}

/** Master-detail account list, mirroring DealView.tsx's structure (chip picker + detail grid) so an
 *  account reads with the same shape a deal does — sector/strategic overview, meeting history, mapped
 *  people, associated deals, and the cited reasons this account has won/lost on. */
export const AccountsView = memo(function AccountsView({ data }: Props) {
  const [params, setParams] = useSearchParams()
  const acctParam = params.get('acct')
  const [selected, setSelected] = useState(acctParam ?? data.accounts[0]?.slug ?? '')

  useEffect(() => {
    if (acctParam && acctParam !== selected) {
      setSelected(acctParam)
    } else if (
      !acctParam &&
      (!selected || !data.accounts.some((a) => a.slug === selected || slug(a.name) === selected)) &&
      data.accounts.length > 0
    ) {
      setSelected(data.accounts[0].slug)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acctParam, data.accounts])

  const account = useMemo(
    () => data.accounts.find((a) => a.slug === selected || slug(a.name) === selected),
    [data.accounts, selected],
  )

  const nodeById = useMemo(
    () => new Map(data.account_graph.nodes.map((n) => [n.id, n])),
    [data.account_graph.nodes],
  )

  const linkedEntityIdsByAccount = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const e of data.account_graph.edges) {
      if (e.from.startsWith('account:')) {
        let s = map.get(e.from)
        if (!s) {
          s = new Set()
          map.set(e.from, s)
        }
        s.add(e.to)
      }
      if (e.to.startsWith('account:')) {
        let s = map.get(e.to)
        if (!s) {
          s = new Set()
          map.set(e.to, s)
        }
        s.add(e.from)
      }
    }
    return map
  }, [data.account_graph.edges])

  const accountMeetingFiles = useMemo(
    () => new Set((account?.meetings ?? EMPTY_MEETINGS).map((m) => m.file)),
    [account],
  )

  const { dealsHere, peopleHere, decisions } = useMemo(() => {
    if (!account) return { dealsHere: [], peopleHere: [], decisions: summarizeAccountDecisions([]) }
    const nameSlug = slug(account.name)
    const linked = linkedEntityIdsByAccount.get(`account:${account.slug}`)
    const matchesName = (raw: string | null | undefined): boolean => {
      if (!raw) return false
      const s = slug(raw)
      return s === account.slug || (nameSlug !== '' && s === nameSlug)
    }
    const nextDeals = data.deals.filter(
      (d) => matchesName(d.account) || (linked !== undefined && linked.has(`deal:${d.bid_id}`)),
    )
    const nextPeople = data.people.filter(
      (p) => matchesName(p.account) || (linked !== undefined && linked.has(`person:${p.slug}`)),
    )
    return {
      dealsHere: nextDeals,
      peopleHere: nextPeople,
      decisions: summarizeAccountDecisions(nextDeals),
    }
  }, [account, data.deals, data.people, linkedEntityIdsByAccount])

  function selectAccount(acctSlug: string) {
    setSelected(acctSlug)
    setParams({ acct: acctSlug })
  }

  if (!account) {
    // Distinguish a genuinely empty brain from a deep-link to a slug that no longer exists (renamed
    // account, stale bookmark, hand-typed URL) — the old `?? data.accounts[0]` silently showed the
    // WRONG account instead, with no signal that anything was off.
    if (acctParam && data.accounts.length > 0) {
      return (
        <div className="mx-auto max-w-7xl px-6 py-8">
          <h1 className="text-2xl font-semibold text-white/95">Accounts</h1>
          <div className="mt-6 rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-6 text-sm text-white/60">
            No account named &ldquo;{acctParam}&rdquo;. It may have been renamed or merged.{' '}
            <button
              type="button"
              onClick={() => selectAccount(data.accounts[0].slug)}
              className="text-mantu-light hover:underline"
            >
              Go to {data.accounts[0].name}
            </button>
            .
          </div>
        </div>
      )
    }
    return (
      <EmptyState
        title="Accounts"
        standfirst="Every mapped account: relationships, deals, and why you win or lose."
        headline="No accounts mapped yet."
        body="Accounts appear here as Métis extracts them from your meetings. Once a meeting names a company, it shows up with the people mapped to it, the deals in flight, and the quoted lines behind every win and loss."
      />
    )
  }

  const node = nodeById.get(`account:${account.slug}`)
  const today = localDay()
  const calls = data.calls ?? EMPTY_CALLS

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">Accounts</h1>
      <p className="mt-1 text-sm text-white/50">Every mapped account: relationships, deals, and why you win or lose.</p>

      <div className="mt-6 flex flex-wrap gap-2">
        {data.accounts.map((a) => {
          const n = nodeById.get(`account:${a.slug}`)
          return (
            <button
              key={a.slug}
              onClick={() => selectAccount(a.slug)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                a.slug === account.slug
                  ? 'border-mantu bg-mantu text-white'
                  : 'border-white/10 bg-white/5 text-white/60 hover:border-mantu/40'
              }`}
            >
              <span
                className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle"
                style={{ background: freshnessColor(n?.freshness) }}
                title={n?.freshness ? `${freshnessLabel(n.freshness)} · ${n.days_quiet}d quiet` : undefined}
              />
              {n?.unmapped && (
                <span
                  className="mr-1.5 inline-flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center rounded-full align-middle text-[8px] font-bold text-black/80"
                  style={{ background: 'var(--color-band-negative)' }}
                  title="Unexplored: no people mapped at this account"
                >
                  !
                </span>
              )}
              {a.name}
            </button>
          )
        })}
      </div>

      <AnimatePresence mode="wait">
        <motion.div
          key={account.slug}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.25 }}
          className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3"
        >
          <div className="lg:col-span-1 space-y-4">
            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h2 className="text-lg font-semibold text-white/90">
                {account.name}
                {account.unconfirmed && <UnconfirmedTag />}
              </h2>
              <dl className="mt-3 space-y-2 text-sm">
                <Row
                  label="Sector"
                  value={account.sector}
                  extra={
                    account.field_state?.sector === 'extracted' && (
                      <AcceptSuggestion
                        entityKind="account"
                        entityId={account.slug}
                        field="sector"
                        expectedValue={account.field_value?.sector}
                      />
                    )
                  }
                />
                <Row label="Strategic account" value={account.strategic ? 'Yes' : 'No'} />
                <Row label="Deals" value={String(dealsHere.length)} />
                <Row label="People mapped" value={String(peopleHere.length)} />
                {node?.freshness && (
                  <Row
                    label="Last touched"
                    value={node.days_quiet === 0 ? 'today' : `${node.days_quiet}d ago`}
                    dot={freshnessColor(node.freshness)}
                    title={freshnessLabel(node.freshness)}
                  />
                )}
              </dl>
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                Meeting history
              </h3>
              <Timeline meetings={account.meetings ?? EMPTY_MEETINGS} emptyText="No meetings mapped to this account yet." />
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                Mapped people
              </h3>
              <div className="space-y-2">
                {peopleHere.map((p) => {
                  return (
                    <Link
                      key={p.slug}
                      to={`/people?person=${encodeURIComponent(p.slug)}`}
                      className="flex items-center justify-between rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-xs transition-colors hover:border-mantu/40 hover:bg-white/5"
                    >
                      <span className="text-white/80">{p.name}</span>
                      {p.role && <span className="truncate text-white/40">{p.role}</span>}
                    </Link>
                  )
                })}
                {peopleHere.length === 0 && (
                  <div className="text-xs text-white/30">No people mapped at this account yet.</div>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">Deals</h3>
              <div className="space-y-2">
                {dealsHere.map((d, i) => (
                  <Link
                    key={d.bid_id || `${d.display_name}-${i}`}
                    to={`/deals?bid=${d.bid_id}`}
                    className="flex items-center justify-between rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-xs transition-colors hover:border-mantu/40 hover:bg-white/5"
                  >
                    <span className="text-white/80">{d.display_name}</span>
                    <span className="text-white/40">{d.stage}</span>
                  </Link>
                ))}
                {dealsHere.length === 0 && (
                  <div className="text-xs text-white/30">No deals tracked for this account yet.</div>
                )}
              </div>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-6">
            <DeliveryHealthPanel
              accountSlug={account.slug}
              accountName={account.name}
              accountMeetingFiles={accountMeetingFiles}
              calls={calls}
            />
            <DecisionsSection summary={decisions} unavailable={data.decisionsUnavailable === true} today={today} />
            <div>
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                Positive signals heard ({account.win_reasons.length})
              </h3>
              {account.win_reasons.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/15 p-6 text-center text-xs text-white/30">
                  No positive signals heard on calls for this account yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {account.win_reasons.map((r, i) => (
                    <ReasonCard key={i} statement={r.statement} quote={r.quote} meeting={r.meeting} tone="win" delay={i * 0.05} />
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                Objections heard ({account.loss_reasons.length})
              </h3>
              {account.loss_reasons.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/15 p-6 text-center text-xs text-white/30">
                  No objections heard on calls for this account yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {account.loss_reasons.map((r, i) => (
                    <ReasonCard key={i} statement={r.statement} quote={r.quote} meeting={r.meeting} tone="loss" delay={i * 0.05} />
                  ))}
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  )
})

function Row({
  label,
  value,
  dot,
  title,
  extra,
}: {
  label: string
  value: string
  dot?: string
  title?: string
  // Rendered after the value — the dashboard's Accept-suggestion affordance, when a caller has one.
  extra?: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between border-b border-white/5 pb-1.5">
      <dt className="text-white/40">{label}</dt>
      <dd className="flex items-center gap-1.5 font-medium text-white/85" title={title}>
        {dot && <span className="h-2 w-2 rounded-full" style={{ background: dot }} />}
        {value}
        {extra}
      </dd>
    </div>
  )
}

const ReasonCard = memo(function ReasonCard({
  statement,
  quote,
  meeting,
  tone,
  delay,
}: {
  statement: string
  quote: string
  meeting: string
  tone: 'win' | 'loss'
  delay: number
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay }}
      className="rounded-lg border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-4"
    >
      <div className="flex items-center gap-2">
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            tone === 'win' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
          }`}
        >
          {tone === 'win' ? 'Signal' : 'Objection'}
        </span>
      </div>
      <p className="mt-2 break-words text-sm text-white/85 [overflow-wrap:anywhere]">{statement}</p>
      <div className="mt-2 rounded-md bg-black/20 p-2 text-xs text-white/50">
        <div className="mb-1 font-mono text-[10px] text-mantu-light/80">{meeting}</div>
        {quote && <div className="break-words italic [overflow-wrap:anywhere]">&ldquo;{quote}&rdquo;</div>}
      </div>
    </motion.div>
  )
})
