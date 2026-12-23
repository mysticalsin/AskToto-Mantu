import { memo, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { DashboardData } from '../types/data'
import { EmptyState } from '../components/EmptyState'
import { PreCallBrief } from '../components/opportunity/PreCallBrief'
import { PrepareCall } from '../components/PrepareCall'
import { Source } from '../components/Source'
import { unreadCounts, UnreadMeetings } from '../components/UnreadMeetings'
import { briefInput } from '../lib/briefTarget'
import { dueText, shortDate } from '../lib/dates'
import { newMeetings, olderPromises, openPromises, todoRows, type PromiseRow, type Target, type TodoRow } from '../lib/today'
import { localDay } from '../../../src/shared/brain-decision-labels'

const PROMISES_SHOWN = 4
const PAGE = 50
const panel = 'rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-3'
const heading = 'text-sm font-semibold uppercase tracking-wide text-white/80'
const row = 'block rounded-lg border border-white/5 bg-black/20 px-3 py-1.5'
const more = 'mt-2 text-xs font-semibold text-mantu-light hover:underline'

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

function facts(owner: string, label: 'open' | 'quiet', days: number | null, said: string, met: string, today: string, promise: string): string {
  const when = dueText(said, met, today, promise)
  return [owner, days !== null && `${label} ${count(days, 'day')}`, when].filter(Boolean).join(' · ')
}

function Todo({ item }: { item: TodoRow }) {
  return (
    <li>
      <div className={row}>
        <Link to={`/deals?bid=${item.bid}`} className="block hover:underline">
          <span className="block text-sm font-medium text-white/95 [overflow-wrap:anywhere]">{item.text}</span>
          <span className="block text-xs text-white/80">{facts(item.account, item.kind === 'quiet' ? 'quiet' : 'open', item.days, item.said, item.date, localDay(), item.text)}</span>
        </Link>
        <Source file={item.meeting} date={item.date} quote={item.quote} said={item.words} />
      </div>
    </li>
  )
}

function PromiseLine({ item }: { item: PromiseRow }) {
  return (
    <li className={row}>
      <span className="block text-sm text-white/95 [overflow-wrap:anywhere]">{item.text}</span>
      <span className="block text-xs text-white/80">{facts([item.who, item.owner].filter(Boolean).join(' · '), 'open', item.days, item.said, item.date, localDay(), item.text)}</span>
      <Source file={item.meeting} date={item.date} quote={item.quote} said={item.text} />
    </li>
  )
}

/** A list of promises, fifty at a time: two hundred and fifty at once is a wall nobody reads. */
export function PromiseList({ items }: { items: PromiseRow[] }) {
  const [limit, setLimit] = useState(PAGE)
  return (
    <>
      <ul className="mt-2 space-y-1.5">
        {items.slice(0, limit).map((item) => (
          <PromiseLine key={item.key} item={item} />
        ))}
      </ul>
      {items.length > limit && (
        <button type="button" onClick={() => setLimit(limit + PAGE)} className={more}>
          Show {Math.min(PAGE, items.length - limit)} more
        </button>
      )}
    </>
  )
}

function TodoList({ first, rest, older }: { first: TodoRow[]; rest: TodoRow[]; older: PromiseRow[] }) {
  const [all, setAll] = useState(false)
  const [showOlder, setShowOlder] = useState(false)
  const total = first.length + rest.length
  return (
    <section className={panel} aria-label="To deal with">
      <h2 className={heading}>To deal with ({total})</h2>
      {total === 0 ? (
        <p className="mt-2 text-sm text-white/80">Nothing recent from your meetings needs action.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {(all ? [...first, ...rest] : first).map((item) => (
            <Todo key={item.bid} item={item} />
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className={`${more} mr-3`}>
          {all ? 'Show fewer' : `All (${total})`}
        </button>
      )}
      {older.length > 0 && (
        <>
          <button type="button" aria-expanded={showOlder} onClick={() => setShowOlder((v) => !v)} className={`${more} block`}>
            {count(older.length, 'older promise')}, oldest {count(older[0].days ?? 0, 'day')}
          </button>
          {showOlder && <PromiseList items={older} />}
        </>
      )}
      <p className="mt-2 text-xs text-white/60">Dated promises first, then what stands on accounts met in the last 30 days, then the rest.</p>
    </section>
  )
}

function Promises({ yours, theirs, listed }: { yours: PromiseRow[]; theirs: PromiseRow[]; listed: ReadonlySet<string> }) {
  const [side, setSide] = useState<'yours' | 'theirs'>('yours')
  const [all, setAll] = useState(false)
  const items = side === 'yours' ? yours : theirs
  // The first lines never repeat what the list beside them already says.
  const fresh = items.filter((p) => !p.old && !listed.has(p.key))
  const shown = all ? [...fresh, ...items.filter((p) => !fresh.includes(p))] : fresh.slice(0, PROMISES_SHOWN)
  const tab = (id: 'yours' | 'theirs', label: string): ReactNode => (
    <button
      type="button"
      aria-pressed={side === id}
      onClick={() => {
        setSide(id)
        setAll(false)
      }}
      className={`rounded-md px-2.5 py-0.5 text-xs font-semibold ${side === id ? 'bg-mantu text-white' : 'bg-white/5 text-white/80 hover:bg-white/10'}`}
    >
      {label}
    </button>
  )
  return (
    <section className={panel} aria-label="Promises">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={heading}>Promises</h2>
        <span className="ml-auto flex gap-1">
          {tab('yours', `Yours (${yours.length})`)}
          {tab('theirs', `Theirs (${theirs.length})`)}
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-2 text-sm text-white/80">
          {items.length > 0 ? 'No other recent promise.' : side === 'yours' ? 'No open promise from you.' : 'No open promise from them.'}
        </p>
      ) : (
        <PromiseList key={side} items={shown} />
      )}
      {items.length > Math.min(fresh.length, PROMISES_SHOWN) && (
        <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className={more}>
          {all ? 'Show fewer' : `All promises (${items.length})`}
        </button>
      )}
    </section>
  )
}

function UpdateNow() {
  if (typeof window === 'undefined' || !window.intelligence?.backfill) return null
  return (
    <button
      type="button"
      onClick={() => void window.intelligence?.backfill()}
      className="rounded-md bg-mantu px-3 py-1.5 text-xs font-semibold text-white hover:bg-mantu/90"
    >
      Update Intelligence
    </button>
  )
}

/**
 * Today: what to read two minutes before a call. One box to prepare a call, what needs action in a fixed order,
 * the open promises, and what the last seven days added. Every line names its meeting and date.
 */
export const BriefingView = memo(function BriefingView({ data }: { data: DashboardData }) {
  const [params, setParams] = useSearchParams()
  const today = localDay()
  const todo = useMemo(() => todoRows(data, today), [data, today])
  const promised = useMemo(() => openPromises(data, today), [data, today])
  const fresh = useMemo(() => newMeetings(data, today), [data, today])
  const older = useMemo(() => olderPromises(promised), [promised])
  const listed = useMemo(() => new Set(todo.first.map((r) => r.key)), [todo])

  const picked = params.get('for')
  const target = useMemo(() => {
    const [kind, id] = (picked ?? '').split(/:(.*)/s)
    if (!id) return null
    const list = kind === 'deal' ? data.deals.map((d) => [d.bid_id, d.display_name]) : (kind === 'person' ? data.people : data.accounts).map((e) => [e.slug, e.name])
    const label = list.find(([key]) => key === id)?.[1]
    return label ? ({ kind: kind as Target['kind'], id, label } satisfies Target) : null
  }, [picked, data])
  const input = useMemo(() => (target ? briefInput(data, target) : null), [data, target])
  const open = (next: string | null): void => setParams(next ? { for: next } : {}, { replace: true })

  if (data.people.length === 0 && data.deals.length === 0 && data.accounts.length === 0) {
    if (data.ingest_errors.length > 0 || data.unread_meetings?.length) {
      return (
        <div className="mx-auto max-w-7xl px-6 py-8">
          <h1 className="mb-6 text-2xl font-semibold text-white/95">Today</h1>
          <UnreadMeetings data={data} />
        </div>
      )
    }
    const meetings = data.meetings_feed.length || data.status.meetings
    return (
      <EmptyState
        title="Today"
        standfirst="What to read before a call."
        headline="No people, deals, or accounts in Mantu Intelligence yet."
        body={meetings > 0 ? 'Your meetings are saved, but nothing has been read from them yet.' : 'Record or import a meeting first.'}
        action={<UpdateNow />}
      />
    )
  }

  const unread = unreadCounts(data)
  const readUpTo = shortDate(data.meetings_feed.map((m) => m.date).sort().pop(), today)
  const waiting = unread.failed + unread.waiting

  return (
    <div className="mx-auto max-w-7xl px-6 py-3">
      <h1 className="sr-only">Today</h1>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        <PrepareCall data={data} onPick={(t) => open(`${t.kind}:${t.id}`)} />
        <p className="py-1.5 text-xs text-white/80">
          {readUpTo && `Read up to ${readUpTo}`}
          {waiting > 0 && (
            <>
              {readUpTo && ' · '}
              <Link to="/meetings" className="text-amber-200 underline">
                {count(waiting, 'meeting')} not read yet
              </Link>
            </>
          )}
        </p>
      </div>

      {input ? (
        <div className="mt-2">
          <PreCallBrief input={input} onDeal={(bid) => open(`deal:${bid}`)} onClose={() => open(null)} />
        </div>
      ) : (
        <div className="mt-2 grid grid-cols-1 items-start gap-3 lg:grid-cols-5">
          <div className="lg:col-span-3">
            <TodoList first={todo.first} rest={todo.rest} older={older} />
          </div>
          <div className="lg:col-span-2">
            <Promises yours={promised.yours} theirs={promised.theirs} listed={listed} />
          </div>
        </div>
      )}

      <section aria-label="New meetings" className="mt-3 text-xs text-white/80">
        <h2 className="inline font-semibold uppercase tracking-wide">
          New since {shortDate(fresh.since, today)} ({count(fresh.rows.length, 'meeting')})
        </h2>
        {fresh.rows.slice(0, 3).map((m) => (
          <span key={m.slug}>
            {' · '}
            <Link to={`/meetings?highlight=${m.slug}`} className="text-mantu-light hover:underline">
              {m.title}, {shortDate(m.date, today)}
            </Link>
            {(m.promises > 0 || m.objections > 0) &&
              `: ${[m.promises > 0 && count(m.promises, 'promise'), m.objections > 0 && count(m.objections, 'objection')].filter(Boolean).join(', ')}`}
          </span>
        ))}
        {fresh.rows.length > 3 && (
          <span>
            {' · '}
            <Link to="/meetings" className="text-mantu-light hover:underline">
              {fresh.rows.length - 3} more
            </Link>
          </span>
        )}
      </section>
    </div>
  )
})
