import { memo, useEffect, useMemo, useState } from 'react'
import { SameCompany } from '../components/SameCompany'
import { Link, useSearchParams } from 'react-router-dom'
import type { DashboardData, MeetingRef } from '../types/data'
import type { CallInsight } from '../lib/opportunity/types'
import { freshnessColor, freshnessLabel } from '../lib/format'
import { AccountsOrPeople, EntityList } from '../components/EntityList'
import { slug } from '../lib/slug'
import { shortDate } from '../lib/dates'
import { repeats, Source } from '../components/Source'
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
    // Somebody who now works at another account has left this one; a graph line from an earlier meeting stays.
    const elsewhere = (raw: string | null | undefined): boolean =>
      !!raw && data.accounts.some((a) => a.slug !== account.slug && (a.slug === slug(raw) || slug(a.name) === slug(raw)))
    const nextDeals = data.deals.filter(
      (d) => matchesName(d.account) || (linked !== undefined && linked.has(`deal:${d.bid_id}`)),
    )
    const nextPeople = data.people.filter(
      (p) => matchesName(p.account) || (linked?.has(`person:${p.slug}`) === true && !elsewhere(p.account)),
    )
    return {
      dealsHere: nextDeals,
      peopleHere: nextPeople,
      decisions: summarizeAccountDecisions(nextDeals),
    }
  }, [account, data.accounts, data.deals, data.people, linkedEntityIdsByAccount])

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
      <SameCompany data={data} />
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
        body="Accounts appear here as Métis extracts them from your meetings. Once a meeting names a company, it shows up with its people, the deals in flight, and the quoted lines behind every win and loss."
      />
    )
  }

  const node = nodeById.get(`account:${account.slug}`)
  const today = localDay()
  const calls = data.calls ?? EMPTY_CALLS

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">Accounts</h1>
      <SameCompany data={data} />
      <div className="mt-4 grid grid-cols-1 items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <EntityList
          label="accounts"
          selected={account.slug}
          onSelect={selectAccount}
          header={<AccountsOrPeople
            active="accounts"
            link={(to, label, current) => (
              <Link
                key={to}
                to={to}
                aria-current={current ? 'page' : undefined}
                className={`rounded-md px-3 py-1 text-xs font-semibold ${current ? 'bg-mantu text-white' : 'bg-white/5 text-white/80 hover:bg-white/10'}`}
              >
                {label}
              </Link>
            )}
          />}
          items={data.accounts.map((a) => {
            const n = nodeById.get(`account:${a.slug}`)
            return {
              id: a.slug,
              name: a.name,
              meta: [a.sector, shortDate(n?.last_touch) && `last met ${shortDate(n?.last_touch)}`].filter(Boolean).join(' · '),
              reason: n?.unmapped ? 'No people known yet' : undefined
            }
          })}
        />
        <div key={account.slug} className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-3">
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h2 className="text-lg font-semibold text-white/90">{account.name}</h2>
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
                <Row label="People" value={String(peopleHere.length)} />
                {node?.freshness && (
                  <Row
                    label="Last met"
                    value={shortDate(node.last_touch) || 'Unknown'}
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
              <Timeline meetings={account.meetings ?? EMPTY_MEETINGS} emptyText="No meetings with this account yet." />
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                People
              </h3>
              <div className="space-y-2">
                {peopleHere.map((p) => {
                  return (
                    <Link
                      key={p.slug}
                      to={`/people?person=${encodeURIComponent(p.slug)}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-xs transition-colors hover:border-mantu/40 hover:bg-white/5"
                    >
                      <span className="text-white/80">{p.name}</span>
                      {p.role && <span className="text-right text-white/60">{p.role}</span>}
                    </Link>
                  )
                })}
                {peopleHere.length === 0 && (
                  <div className="text-xs text-white/60">No people mapped at this account yet.</div>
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
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-xs transition-colors hover:border-mantu/40 hover:bg-white/5"
                  >
                    <span className="text-white/80">{d.display_name}</span>
                    <span className="text-white/60">{d.stage}</span>
                  </Link>
                ))}
                {dealsHere.length === 0 && (
                  <div className="text-xs text-white/60">No deals tracked for this account yet.</div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-6 xl:col-span-2">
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
                <p className="text-xs text-white/60">
                  No positive signals heard on calls for this account yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {account.win_reasons.map((r, i) => (
                    <ReasonCard key={i} statement={r.statement} quote={r.quote} meeting={r.meeting} tone="win" />
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
                Objections heard ({account.loss_reasons.length})
              </h3>
              {account.loss_reasons.length === 0 ? (
                <p className="text-xs text-white/60">
                  No objections heard on calls for this account yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {account.loss_reasons.map((r, i) => (
                    <ReasonCard key={i} statement={r.statement} quote={r.quote} meeting={r.meeting} tone="loss" />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
})

function Row({
  label,
  value,
  dot,
  title,
  extra,
  quote,
}: {
  label: string
  value: string
  dot?: string
  title?: string
  // Rendered after the value — the dashboard's Accept-suggestion affordance, when a caller has one.
  extra?: React.ReactNode
  /** The words behind an unconfirmed value: read them before pressing Accept. */
  quote?: string
}) {
  return (
    <div className="border-b border-white/5 pb-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <dt className="text-white/60">{label}</dt>
        <dd className="ml-auto flex min-w-0 items-center gap-1.5 text-right font-medium text-white/85 [overflow-wrap:anywhere]" title={title}>
          {dot && <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ background: dot }} />}
          {value}
        </dd>
      </div>
      {quote !== undefined && (
        <p className="mt-1 text-xs text-white/80 [overflow-wrap:anywhere]">{quote ? <q className="italic">{quote}</q> : 'No exact words kept'}</p>
      )}
      {extra && <div className="mt-1 flex justify-end">{extra}</div>}
    </div>
  )
}

const ReasonCard = memo(function ReasonCard({
  statement,
  quote,
  meeting,
  tone,
}: {
  statement: string
  quote: string
  meeting: string
  tone: 'win' | 'loss'
}) {
  return (
    <div className="rounded-lg border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-4">
      <div className="flex items-center gap-2">
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
            tone === 'win' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
          }`}
        >
          {tone === 'win' ? 'Signal' : 'Objection'}
        </span>
      </div>
      <p className="mt-2 break-words text-sm text-white/85 [overflow-wrap:anywhere]">{statement}</p>
      <div className="mt-2 rounded-md bg-black/20 p-2 text-xs text-white/60">
        <Source file={meeting} quote={quote} said={statement} className="mb-1" />
        {!repeats(quote, statement) && (
          <div className="break-words italic [overflow-wrap:anywhere]">{quote ? <q>{quote}</q> : 'No exact words kept'}</div>
        )}
      </div>
    </div>
  )
})
