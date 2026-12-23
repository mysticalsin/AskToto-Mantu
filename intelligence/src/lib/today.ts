// What the first screen says. Every row carries the meeting it came from: a line without one is left out,
// and no date, name or advice is added to what was said.
import type { Commitment, DashboardData, Deal } from '../types/data'
import { daysSince } from './dates.ts'
import { chronological, isAnalysed } from './opportunity/types.ts'
import { slug } from './slug.ts'

export const QUIET_DAYS = 45
export const NEW_DAYS = 7
const NO_NAME = 'their side, no name said'

export interface PromiseRow {
  text: string
  /** Who promised, for the other side; '' for yours. */
  who: string
  /** The account or deal it belongs to. */
  owner: string
  days: number | null
  /** The timing words as said, never turned into a date. */
  said: string
  meeting: string
  date: string
}

export type TodoKind = 'yours' | 'broken' | 'objection' | 'quiet'
const RANK: Record<TodoKind, number> = { yours: 0, broken: 1, objection: 2, quiet: 3 }

export interface TodoRow {
  kind: TodoKind
  bid: string
  account: string
  text: string
  days: number | null
  said: string
  meeting: string
  date: string
}

const isYours = (by: string): boolean => /^(you|me)$/i.test(by.trim())
const nameOf = (by: string): string => (!by.trim() || /^them$/i.test(by.trim()) ? NO_NAME : by.trim())
const oldestFirst = (a: { date: string }, b: { date: string }): number => (a.date || '9').localeCompare(b.date || '9')

/** Every sourced promise once: the same one is written on its deal and on the person who made it. */
function ledger(data: DashboardData): Array<{ c: Commitment; owner: string }> {
  const seen = new Set<string>()
  const out: Array<{ c: Commitment; owner: string }> = []
  const add = (c: Commitment, owner: string): void => {
    const key = `${c.text}||${c.by}||${c.meeting}||${c.date}`
    if (!c.meeting || seen.has(key)) return
    seen.add(key)
    out.push({ c, owner })
  }
  for (const d of data.deals) for (const c of d.commitments ?? []) add(c, d.account || d.display_name)
  for (const p of data.people) for (const c of p.commitments ?? []) add(c, p.account ?? '')
  return out
}

export function openPromises(data: DashboardData, today: string): { yours: PromiseRow[]; theirs: PromiseRow[] } {
  const yours: PromiseRow[] = []
  const theirs: PromiseRow[] = []
  for (const { c, owner } of ledger(data)) {
    if (c.status !== 'open') continue
    const mine = isYours(c.by)
    const row = { text: c.text, who: mine ? '' : nameOf(c.by), owner, days: daysSince(c.date, today), said: c.due_hint, meeting: c.meeting, date: c.date }
    ;(mine ? yours : theirs).push(row)
  }
  return { yours: yours.sort(oldestFirst), theirs: theirs.sort(oldestFirst) }
}

export function lastMet(deal: Pick<Deal, 'meetingDays' | 'meetings'>): string {
  const days = [...(deal.meetingDays ?? []), ...(deal.meetings ?? []).map((m) => m.date)].filter(Boolean)
  return days.sort().pop() ?? ''
}

function dealRow(data: DashboardData, deal: Deal, today: string): TodoRow | null {
  const sourced = (deal.commitments ?? []).filter((c) => c.meeting).sort(oldestFirst)
  const base = { bid: deal.bid_id, account: deal.account || deal.display_name }
  const fromPromise = (kind: TodoKind, c: Commitment, text: string): TodoRow => ({
    ...base,
    kind,
    text,
    days: daysSince(c.date, today),
    said: c.due_hint,
    meeting: c.meeting,
    date: c.date
  })
  const mine = sourced.find((c) => c.status === 'open' && isYours(c.by))
  if (mine) return fromPromise('yours', mine, `You promised: ${mine.text}`)
  const broken = sourced.find((c) => c.status === 'broken')
  if (broken) return fromPromise('broken', broken, `Not kept: ${broken.text}`)
  const latest = chronological((data.calls ?? []).filter((c) => c.dealBid === deal.bid_id && c.category === 'sales' && isAnalysed(c))).pop()
  const objection = latest?.objections.find((o) => o.resolved === 'open')
  if (latest && objection) {
    return { ...base, kind: 'objection', text: `Open objection: ${objection.objection}`, days: null, said: '', meeting: latest.file, date: latest.date }
  }
  const open = sourced.find((c) => c.status === 'open')
  const quiet = daysSince(lastMet(deal), today)
  if (open && quiet !== null && quiet > QUIET_DAYS) {
    return { ...fromPromise('quiet', open, `${nameOf(open.by)} promised: ${open.text}`), days: quiet }
  }
  return null
}

/** One row per open deal, in a fixed order, the oldest first within each kind. */
export function todoRows(data: DashboardData, today: string): TodoRow[] {
  return data.deals
    .filter((d) => d.outcome === 'open')
    .map((d) => dealRow(data, d, today))
    .filter((r): r is TodoRow => r !== null)
    .sort((a, b) => RANK[a.kind] - RANK[b.kind] || oldestFirst(a, b))
}

export interface NewMeeting {
  slug: string
  title: string
  date: string
  promises: number
  objections: number
}

export function newMeetings(data: DashboardData, today: string): { since: string; rows: NewMeeting[] } {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - NEW_DAYS * 86_400_000).toISOString().slice(0, 10)
  const promised = ledger(data)
  const rows = data.meetings_feed
    .filter((m) => m.date.slice(0, 10) >= since)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((m) => ({
      slug: m.slug,
      title: m.title24,
      date: m.date,
      promises: promised.filter((p) => slug(p.c.meeting) === m.slug).length,
      objections: (data.calls ?? []).filter((c) => slug(c.file) === m.slug).reduce((n, c) => n + c.objections.length, 0)
    }))
  return { since, rows }
}

export interface Target {
  kind: 'account' | 'person' | 'deal'
  id: string
  label: string
}

export function recentAccounts(data: DashboardData): Target[] {
  const last = (meetings: Array<{ date: string }> | undefined): string => (meetings ?? []).map((m) => m.date).sort().pop() ?? ''
  return data.accounts
    .map((a) => ({ a, date: last(a.meetings) }))
    .filter((x) => x.date)
    .sort((x, y) => y.date.localeCompare(x.date))
    .slice(0, 3)
    .map(({ a }) => ({ kind: 'account' as const, id: a.slug, label: a.name }))
}

/** Accounts, then people, then deals whose name contains what is typed (case and accents ignored). */
export function findTargets(data: DashboardData, query: string, limit = 6): Target[] {
  const q = slug(query)
  if (!query.trim() || !q) return []
  const all: Target[] = [
    ...data.accounts.map((a) => ({ kind: 'account' as const, id: a.slug, label: a.name })),
    ...data.people.map((p) => ({ kind: 'person' as const, id: p.slug, label: p.name })),
    ...data.deals.map((d) => ({ kind: 'deal' as const, id: d.bid_id, label: d.display_name }))
  ]
  return all.filter((t) => slug(t.label).includes(q)).slice(0, limit)
}
