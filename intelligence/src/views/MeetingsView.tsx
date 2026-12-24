import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { UnreadList } from '../components/UnreadList'
import { UnreadMeetings } from '../components/UnreadMeetings'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import type { DashboardData, MeetingFeedRow } from '../types/data'
import { bandColor, bandLabel } from '../lib/format'
import { meetingsPerWeek } from '../lib/momentum'
import { slug } from '../lib/slug'
import { shortDate } from '../lib/dates'
import { buildMeetingConnections, type ConnectionsInput } from '../lib/connections'
import { CallTypeMenu } from '../components/CallTypeMenu'
import { EmptyState } from '../components/EmptyState'
import { NeedsCallType } from '../components/NeedsCallType'
import { useCallTypes } from '../lib/callTypes'
import { needingRows } from '../lib/needsCallType'
import { meetingHasContent } from '../lib/meetingContent'
import { OpensMeeting } from '../components/Source'
import type { CallTypeListResult } from '../../../src/shared/call-type-catalog'

interface Props {
  data: DashboardData
}

const PAGE = 50
const RELATED = 8

/**
 * The meeting feed the dashboard never had: every ingested meeting, newest first, with a thin
 * cadence strip on top. Outer container/scroll pattern copied from StatsView for visual consistency.
 */
export const MeetingsView = memo(function MeetingsView({ data }: Props) {
  const { map: callTypes, refresh } = useCallTypes()
  const [onlyNeeding, setOnlyNeeding] = useState(false)
  const now = Math.floor(Date.now() / 60_000) * 60_000
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const stateHighlight =
    location.state && typeof location.state === 'object' && 'highlight' in location.state
      ? String((location.state as { highlight?: unknown }).highlight ?? '')
      : ''
  const highlightSlug = searchParams.get('highlight') || stateHighlight || null
  const withContent = useMemo(
    () => data.meetings_feed.filter((m) => meetingHasContent(m)),
    [data.meetings_feed]
  )
  const [account, setAccount] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const accountNames = useMemo(
    () => [...new Set(withContent.map((m) => m.account).filter((a): a is string => !!a))].sort((a, b) => a.localeCompare(b)),
    [withContent]
  )
  const meetings = useMemo(
    () =>
      withContent
        .filter((m) => !onlyNeeding || (m.file && callTypes[m.file]?.needsClassification))
        .filter((m) => !account || m.account === account),
    [onlyNeeding, account, withContent, callTypes]
  )
  // A highlighted meeting further down is drawn too, so the link that named it can reach it.
  const highlightAt = highlightSlug ? meetings.findIndex((m) => m.slug === highlightSlug) : -1
  const shown = meetings.slice(0, Math.max(limit, highlightAt + 1))
  const links = useMemo(
    () => ({
      people: data.people,
      accounts: data.accounts,
      deals: data.deals.map((d) => ({ bid_id: d.bid_id, display_name: d.display_name, meetings: d.meetings ?? [] })),
      meetings_feed: data.meetings_feed
    }),
    [data]
  )

  const handleToggleNeeding = useCallback(() => setOnlyNeeding((v) => !v), [])
  const handleRefresh = useCallback(() => {
    void refresh()
  }, [refresh])

  // meetingsPerWeek only reads `.date` — pass the minimal shape rather than the full feed row so this
  // stays structurally valid regardless of how MeetingFeedRow's other fields evolve.
  const density = useMemo(
    () => meetingsPerWeek(meetings.map((m) => ({ date: m.date })), now, 12),
    [meetings, now],
  )
  const maxCount = Math.max(0, ...density.buckets.map((b) => b.count))

  // Real account node ids from the same graph the Relationships tab renders — an account badge only
  // becomes a link when a matching node genuinely exists, otherwise it stays the plain text it is today.
  const { accountNodeIds, accountNodeByKey } = useMemo(() => {
    const ids = new Set<string>()
    const byKey = new Map<string, string>()
    for (const a of data.accounts) {
      const id = `account:${a.slug}`
      byKey.set(a.slug, id)
      const ns = slug(a.name)
      if (ns && !byKey.has(ns)) byKey.set(ns, id)
    }
    for (const n of data.account_graph.nodes) {
      if (n.type !== 'account') continue
      ids.add(n.id)
      const bare = n.id.replace(/^account:/, '')
      if (!byKey.has(bare)) byKey.set(bare, n.id)
      const ls = slug(n.label)
      if (ls && !byKey.has(ls)) byKey.set(ls, n.id)
    }
    return { accountNodeIds: ids, accountNodeByKey: byKey }
  }, [data.account_graph.nodes, data.accounts])
  const needing = useMemo(() => needingRows(callTypes), [callTypes])

  if (withContent.length === 0 && needing.length === 0) {
    if (data.unread_meetings?.length)
      return (
        <div className="mx-auto max-w-7xl px-6 py-8">
          <h1 className="mb-6 text-2xl font-semibold text-white/95">Meetings</h1>
          <UnreadMeetings data={data} />
          <UnreadList data={data} />
        </div>
      )
    return (
      <EmptyState
        title="Meetings"
        standfirst=""
        headline="No meeting with a transcript or a note yet."
        body=""
      />
    )
  }

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">Meetings</h1>
      <div className="mt-4">
        <UnreadMeetings data={data} />
        <UnreadList data={data} />
      </div>
      <p className="mt-1 text-xs text-white/60">
        {withContent.length > 0
          ? `Newest first: ${meetings.length} total${density.undated > 0 ? `, ${density.undated} undated (excluded from the cadence strip below)` : ''}.`
          : `${needing.length} meeting${needing.length === 1 ? '' : 's'} waiting for a call type before entering Mantu Intelligence.`}
      </p>

      <NeedsCallType
        callTypes={callTypes}
        onlyNeeding={onlyNeeding}
        onToggle={handleToggleNeeding}
        onChanged={handleRefresh}
      />

      {withContent.length > 0 && (
      <div className="mt-6 rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-4">
        <div className="mb-2 flex items-center justify-between text-xs uppercase tracking-wide text-white/60">
          <span>Meeting cadence: last 12 weeks</span>
          {maxCount > 0 && <span className="text-white/60">peak {maxCount}/wk</span>}
        </div>
        {meetings.length === 0 ? (
          <p className="text-xs italic text-white/60">No meetings ingested yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <svg viewBox="0 0 360 40" width="100%" height="40" preserveAspectRatio="none" className="min-w-[360px]">
              {density.buckets.map((b, i) => {
                const barW = 360 / density.buckets.length
                const h = maxCount > 0 ? (b.count / maxCount) * 32 : 0
                return (
                  <rect
                    key={b.weekStartISO}
                    x={i * barW + barW * 0.15}
                    y={36 - h}
                    width={barW * 0.7}
                    height={b.count > 0 ? Math.max(h, 2) : 0.5}
                    fill="var(--color-mantu-light)"
                    opacity={b.count > 0 ? 0.9 : 0.2}
                  >
                    <title>{`Week of ${b.weekStartISO}: ${b.count} meeting${b.count === 1 ? '' : 's'}`}</title>
                  </rect>
                )
              })}
            </svg>
            <div className="mt-1 flex justify-between text-xs text-white/60">
              <span>{shortDate(density.buckets[0].weekStartISO)}</span>
              <span>now</span>
            </div>
          </div>
        )}
      </div>
      )}

      {accountNames.length > 1 && (
        <label className="mt-4 flex items-center gap-2 text-xs text-white/60">
          Account
          <select
            value={account}
            onChange={(e) => {
              setAccount(e.target.value)
              setLimit(PAGE)
            }}
            className="rounded-md border border-white/15 bg-[var(--color-mantu-surface)] px-2 py-1 text-xs text-white/95"
          >
            <option value="">All accounts</option>
            {accountNames.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </label>
      )}

      {withContent.length > 0 && (
      <div className="mt-3 space-y-2">
        {meetings.length === 0 ? (
          <p className="rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-6 text-center text-sm text-white/60">
            No meetings ingested yet.
          </p>
        ) : (
          shown.map((m) => (
            <MeetingRow
              links={links}
              key={m.slug}
              meeting={m}
              accountNodeIds={accountNodeIds}
              accountNodeByKey={accountNodeByKey}
              callTypes={callTypes}
              highlighted={highlightSlug === m.slug}
              onChanged={handleRefresh}
            />
          ))
        )}
        {meetings.length > shown.length && (
          <button type="button" onClick={() => setLimit(shown.length + PAGE)} className="text-sm font-semibold text-mantu-light hover:underline">
            Show {Math.min(PAGE, meetings.length - shown.length)} more
          </button>
        )}
      </div>
      )}
    </div>
  )
})

/** The meetings that share a person, account, deal or topic with this one. Built only when asked for. */
export function Related({ links, slug: meeting }: { links: ConnectionsInput; slug: string }) {
  const rows = useMemo(() => buildMeetingConnections(links, RELATED, meeting), [links, meeting])
  if (rows.length === 0) return <p className="w-full text-xs text-white/60">No related meeting.</p>
  return (
    <ul className="w-full space-y-1 border-t border-white/10 pt-2">
      {rows.map((r) => {
        const other = r.a.slug === meeting ? r.b : r.a
        return (
          <li key={r.id} className="text-xs text-white/60">
            <Link to={`/meetings?highlight=${encodeURIComponent(other.slug)}`} className="text-sm text-mantu-light hover:underline">
              {other.title}
            </Link>
            {` ${shortDate(other.date)} · shares ${r.shared.map((x) => x.via).join(', ')}`}
          </li>
        )
      })}
    </ul>
  )
}

const MeetingRow = memo(function MeetingRow({
  links,
  meeting,
  accountNodeIds,
  accountNodeByKey,
  callTypes,
  highlighted,
  onChanged
}: {
  links: ConnectionsInput
  meeting: MeetingFeedRow
  accountNodeIds: Set<string>
  accountNodeByKey: Map<string, string>
  callTypes: CallTypeListResult
  highlighted?: boolean
  onChanged: () => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const [related, setRelated] = useState(false)
  useEffect(() => {
    if (!highlighted || !rowRef.current) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    rowRef.current.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
  }, [highlighted])
  const callType = meeting.file ? callTypes[meeting.file] : undefined
  const topics = [...new Set(meeting.topics ?? [])]
  const shownTopics = topics.slice(0, 4)
  const extraTopics = topics.length - shownTopics.length
  // Sentiment can be absent (an ungraded/internal meeting) — show a neutral grey dot + honest label
  // instead of an undefined background and a literal title="undefined".
  const hasSentiment = meeting.sentiment != null
  // Deep-link contract: `account:<slug>` matches the id convention minted at ingest (ingest.ts) and
  // carried through unchanged in account_graph.nodes — only link when that exact node exists.
  const accountKey = meeting.account ? slug(meeting.account) : null
  const accountNodeId = accountKey ? (accountNodeByKey.get(accountKey) ?? `account:${accountKey}`) : null
  const accountIsLinkable = accountNodeId !== null && accountNodeIds.has(accountNodeId)
  const accountBadgeClass =
    'flex-shrink-0 rounded-full bg-white/5 px-2 py-0.5 text-xs font-medium text-white/60'
  return (
    <div
      ref={rowRef}
      data-highlighted={highlighted ? 'true' : undefined}
      className={`meeting-row flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 ${
        highlighted
          ? 'border-mantu bg-mantu/10 ring-1 ring-mantu/40'
          : 'border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)]'
      }`}
    >
      <span
        className="h-2.5 w-2.5 flex-shrink-0 rounded-full"
        style={{ background: hasSentiment ? bandColor[meeting.sentiment] : 'rgba(255,255,255,0.28)' }}
        title={hasSentiment ? `Mood: ${bandLabel[meeting.sentiment]}` : 'No mood recorded'}
      />
      {hasSentiment && <span className="sr-only">Mood: {bandLabel[meeting.sentiment]}</span>}
      <span className="flex-shrink-0 whitespace-nowrap text-xs text-white/60">{shortDate(meeting.date) || 'Undated'}</span>
      <span className="min-w-[180px] flex-1 text-sm text-white/85 [overflow-wrap:anywhere]">
        <OpensMeeting file={meeting.file}>{meeting.title24}</OpensMeeting>
      </span>
      {meeting.account && accountIsLinkable && (
        <Link
          to={`/graph?focus=${accountNodeId}`}
          title={`Open ${meeting.account} in Relationships`}
          className={`${accountBadgeClass} transition-colors hover:bg-mantu/25 hover:text-white/85`}
        >
          {meeting.account}
        </Link>
      )}
      {meeting.account && !accountIsLinkable && (
        <span className={accountBadgeClass} title={meeting.account}>
          {meeting.account}
        </span>
      )}
      {meeting.file && callType && <CallTypeMenu file={meeting.file} item={callType} onChanged={onChanged} />}
      {topics.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {shownTopics.map((t) => (
            <span key={t} className="rounded-full bg-white/[0.04] px-2 py-0.5 text-xs text-white/60">
              {t}
            </span>
          ))}
          {extraTopics > 0 && <span className="text-xs text-white/60">+{extraTopics}</span>}
        </div>
      )}
      <button type="button" aria-pressed={related} onClick={() => setRelated((v) => !v)} className="text-xs font-semibold text-mantu-light hover:underline">
        Related
      </button>
      {related && <Related links={links} slug={meeting.slug} />}
    </div>
  )
})
