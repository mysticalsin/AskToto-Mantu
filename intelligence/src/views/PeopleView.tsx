import { memo, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { DashboardData, MeetingRef } from '../types/data'
import { freshnessColor, freshnessLabel } from '../lib/format'
import { ledgerTotals } from '../lib/ledgerstats'
import { slug } from '../lib/slug'
import { dueText, shortDate } from '../lib/dates'
import { Source } from '../components/Source'
import { Timeline } from '../components/Timeline'
import { AccountsOrPeople, EntityList } from '../components/EntityList'
import { AcceptSuggestion } from '../components/AcceptSuggestion'
import { EmptyState } from '../components/EmptyState'

const EMPTY_MEETINGS: MeetingRef[] = []

interface Props {
  data: DashboardData
}

// Same chip language DealView.tsx uses for commitment status.
const commitmentStatusStyle: Record<string, string> = {
  open: 'bg-amber-500/15 text-amber-300',
  kept: 'bg-emerald-500/15 text-emerald-300',
  broken: 'bg-rose-500/15 text-rose-300',
}

// Mirrors the kind vocabulary brainAdapter.ts's toDeal() maps signals through ('positive'/'objection'/
// anything else = neutral) — stance_trail entries carry the same raw kind, unmapped here.
const stanceStyle: Record<string, string> = {
  positive: 'bg-emerald-500/15 text-emerald-300',
  objection: 'bg-rose-500/15 text-rose-300',
}
function stanceLabel(kind: string): string {
  if (kind === 'positive') return 'Positive signal'
  if (kind === 'objection') return 'Objection'
  return 'Neutral observation'
}

/** Master-detail person list, mirroring DealView.tsx's structure — a champion's role/account, meeting
 *  history, commitment ledger, and full stance trail across meetings (for spotting a cooling champion). */
export const PeopleView = memo(function PeopleView({ data }: Props) {
  const [params, setParams] = useSearchParams()
  const personParam = params.get('person')
  const [selected, setSelected] = useState(personParam ?? data.people[0]?.slug ?? '')

  useEffect(() => {
    if (personParam && personParam !== selected) {
      setSelected(personParam)
    } else if (
      !personParam &&
      (!selected || !data.people.some((p) => p.slug === selected || slug(p.name) === selected)) &&
      data.people.length > 0
    ) {
      setSelected(data.people[0].slug)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personParam, data.people])

  const person = useMemo(
    () => data.people.find((p) => p.slug === selected || slug(p.name) === selected),
    [data.people, selected],
  )

  const nodeById = useMemo(
    () => new Map(data.account_graph.nodes.map((n) => [n.id, n])),
    [data.account_graph.nodes],
  )

  const accountSlugByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const a of data.accounts) {
      map.set(a.slug, a.slug)
      const nameSlug = slug(a.name)
      if (nameSlug && !map.has(nameSlug)) map.set(nameSlug, a.slug)
    }
    for (const n of data.account_graph.nodes) {
      if (n.type !== 'account') continue
      const bare = n.id.replace(/^account:/, '')
      if (!map.has(bare)) map.set(bare, bare)
      const labelSlug = slug(n.label)
      if (labelSlug && !map.has(labelSlug)) map.set(labelSlug, bare)
    }
    return map
  }, [data.accounts, data.account_graph.nodes])

  const knownAccountSlugs = useMemo(
    () => new Set(data.accounts.map((a) => a.slug)),
    [data.accounts],
  )

  function selectPerson(personSlug: string) {
    setSelected(personSlug)
    setParams({ person: personSlug })
  }

  if (!person) {
    // Deep-link to a slug that no longer exists (renamed contact, stale bookmark) is a different case
    // from a genuinely empty brain — the old `?? data.people[0]` silently showed the WRONG person instead.
    if (personParam && data.people.length > 0) {
      return (
        <div className="mx-auto max-w-7xl px-6 py-8">
          <h1 className="text-2xl font-semibold text-white/95">People</h1>
          <div className="mt-6 rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-6 text-sm text-white/60">
            No person named &ldquo;{personParam}&rdquo;. It may have been renamed or merged.{' '}
            <button
              type="button"
              onClick={() => selectPerson(data.people[0].slug)}
              className="text-mantu-light hover:underline"
            >
              Go to {data.people[0].name}
            </button>
            .
          </div>
        </div>
      )
    }
    return (
      <EmptyState
        title="People"
        standfirst="Every mapped contact: role, commitments, and the stances they've taken."
        headline="No people mapped yet."
        body="People appear here as Métis extracts them from your meetings. Record or import a meeting where attendees are named, and each one shows up with their role, the commitments they made, and the positions they took."
      />
    )
  }

  const node = nodeById.get(`person:${person.slug}`)
  const commitments = person.commitments ?? []
  const commitmentTotals = ledgerTotals(commitments)
  const sortedCommitments = [...commitments].sort((a, b) => {
    if (a.status === 'open' && b.status !== 'open') return -1
    if (a.status !== 'open' && b.status === 'open') return 1
    return (b.date ?? '').localeCompare(a.date ?? '')
  })
  // StanceTrailEntry carries no date field (see types/data.ts) — there is no honest key to sort by,
  // so this only reverses the ingest-appended order (oldest→newest as recorded) to read newest-first,
  // the same convention every dated list on this page uses. Never fabricates a date to sort on.
  const sortedStanceTrail = [...person.stance_trail].reverse()

  const rawAccountSlug = person.account ? slug(person.account) : null
  const accountSlug = rawAccountSlug ? (accountSlugByKey.get(rawAccountSlug) ?? rawAccountSlug) : null
  const accountLinkId = accountSlug ? `account:${accountSlug}` : null
  const accountIsLinkable =
    accountSlug !== null && (knownAccountSlugs.has(accountSlug) || (accountLinkId !== null && nodeById.has(accountLinkId)))

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">People</h1>
      <div className="mt-4 grid grid-cols-1 items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <EntityList
          label="people"
          selected={person.slug}
          onSelect={selectPerson}
          header={<AccountsOrPeople
            active="people"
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
          items={data.people.map((p) => ({ id: p.slug, name: p.name, meta: [p.role, p.account].filter(Boolean).join(' · ') }))}
        />
        <div key={person.slug} className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-3">
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <h2 className="text-lg font-semibold text-white/90">{person.name}</h2>
              <dl className="mt-3 space-y-2 text-sm">
                <Row
                  label="Role"
                  value={person.role ?? 'Unknown'}
                  extra={
                    person.field_state?.role === 'extracted' && (
                      <AcceptSuggestion
                        entityKind="person"
                        entityId={person.slug}
                        field="role"
                        expectedValue={person.field_value?.role}
                      />
                    )
                  }
                />
                <Row
                  label="Account"
                  value={person.account ?? 'Unmapped'}
                  linkTo={accountIsLinkable && accountSlug ? `/accounts?acct=${encodeURIComponent(accountSlug)}` : undefined}
                  linkTitle={person.account ? `Open ${person.account} in Accounts` : undefined}
                  extra={
                    person.field_state?.org === 'extracted' && (
                      <AcceptSuggestion
                        entityKind="person"
                        entityId={person.slug}
                        field="org"
                        expectedValue={person.field_value?.org}
                      />
                    )
                  }
                />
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
              <Timeline meetings={person.meetings ?? EMPTY_MEETINGS} emptyText="No meetings with this person yet." />
            </div>

            <div className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-white/60">Commitments</h3>
                <span className="text-xs text-white/60">
                  {commitmentTotals.open} open · {commitmentTotals.kept} kept · {commitmentTotals.broken} broken
                </span>
              </div>
              <div className="space-y-3">
                {sortedCommitments.map((c, i) => (
                  <div key={i} className="rounded-lg border border-white/5 bg-black/20 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${commitmentStatusStyle[c.status] ?? ''}`}>
                        {c.status}
                      </span>
                      <Source file={c.meeting} date={c.date} quote={c.quote} said={c.text} showQuote />
                    </div>
                    <p className="mt-1.5 break-words text-xs text-white/80 [overflow-wrap:anywhere]">{c.text}</p>
                    {c.due_hint && <div className="mt-1 text-xs text-white/60">{dueText(c.due_hint, c.date, undefined, c.text)}</div>}
                  </div>
                ))}
                {commitments.length === 0 && (
                  <div className="text-xs text-white/60">No commitments captured for this person yet.</div>
                )}
              </div>
            </div>
          </div>

          <div className="xl:col-span-2">
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              What they said ({sortedStanceTrail.length})
            </h3>
            <div className="space-y-3">
              {sortedStanceTrail.map((entry, i) => (
                <div key={i} className="rounded-lg border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-4">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${stanceStyle[entry.kind] ?? 'bg-white/10 text-white/60'}`}>
                    {stanceLabel(entry.kind)}
                  </span>
                  <p className="mt-2 break-words text-sm text-white/85 [overflow-wrap:anywhere]">{entry.statement}</p>
                  <Source file={entry.meeting} said={entry.statement} className="mt-2" />
                </div>
              ))}
              {sortedStanceTrail.length === 0 && (
                <p className="text-xs text-white/60">
                  Nothing here yet. Only what the transcript names as theirs is listed; open a meeting to read the rest.
                </p>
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
  linkTo,
  linkTitle,
  extra,
  quote,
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
      {quote !== undefined && (
        <p className="mt-1 text-xs text-white/80 [overflow-wrap:anywhere]">{quote ? <q className="italic">{quote}</q> : 'No exact words kept'}</p>
      )}
      {extra && <div className="mt-1 flex justify-end">{extra}</div>}
    </div>
  )
}
