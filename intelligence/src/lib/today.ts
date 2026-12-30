// What the first screen says. Every row carries the meeting it came from: a line without one is left out,
// and no date, name or advice is added to what was said.
import { UNCONFIRMED } from '../../../src/shared/unconfirmed'
import type { Commitment, DashboardData, Deal } from '../types/data'
import { dueDate } from './spokenDue.ts'
import { dayOf, daysSince } from './dates.ts'
import { chronological, isAnalysed } from './opportunity/types.ts'
import { slug } from './slug.ts'

export const QUIET_DAYS = 45
export const NEW_DAYS = 7
/** A promise open longer than this, with no calendar date said, is no longer a first-line item. */
export const OLD_DAYS = 60
/** An account met within this many days is one a person is working on now. */
export const RECENT_DAYS = 30
const DUE_SOON_DAYS = 7
const FIRST_ROWS = 5
const PER_KIND = 2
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
  /** The exact words, '' when none were kept. */
  quote: string
  /** The calendar date said for it, '' when the words held none. */
  due: string
  /** Open for long with no date: summed up in one line, not listed first. */
  old: boolean
  key: string
}

export type TodoKind = 'due' | 'yours' | 'broken' | 'objection' | 'quiet'
const RANK: Record<TodoKind, number> = { due: 0, yours: 1, broken: 2, objection: 3, quiet: 4 }

export interface TodoRow {
  kind: TodoKind
  bid: string
  account: string
  text: string
  days: number | null
  said: string
  meeting: string
  date: string
  due: string
  /** The exact words and, without them, the sentence itself: what to look for in the meeting. */
  quote?: string
  words?: string
  /** The promise this row is about, so the other panel does not repeat it. */
  key: string
}

const isYours = (by: string): boolean => /^(you|me)$/i.test(by.trim())
const nameOf = (by: string): string => (!by.trim() || /^them$/i.test(by.trim()) ? NO_NAME : by.trim())
/** The subject of "... promised:", with no name made up for the other side. */
const promiser = (by: string): string => (isYours(by) ? 'You' : nameOf(by) === NO_NAME ? 'They' : by.trim())
const oldestFirst = (a: { date: string }, b: { date: string }): number => (a.date || '9').localeCompare(b.date || '9')
const newestFirst = (a: { date: string }, b: { date: string }): number => (b.date || '').localeCompare(a.date || '')
const keyOf = (c: Commitment): string => `${c.text}||${c.by}||${c.meeting}||${c.date}`
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** The day the words mean, counted from the meeting; '' when they hold no certain date. */
const statedDue = (c: Commitment): string => (c.text.includes(UNCONFIRMED) ? '' : dueDate(c.due_hint, c.date))
const isOld = (c: Commitment, today: string): boolean => c.status === 'open' && !statedDue(c) && (daysSince(c.date, today) ?? 0) > OLD_DAYS

/** Every sourced promise once: the same one is written on its deal and on the person who made it. */
function ledger(data: DashboardData): Array<{ c: Commitment; owner: string }> {
  const seen = new Set<string>()
  const out: Array<{ c: Commitment; owner: string }> = []
  const add = (c: Commitment, owner: string): void => {
    const key = keyOf(c)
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
    const row = {
      text: c.text,
      who: mine ? '' : nameOf(c.by),
      owner,
      days: daysSince(c.date, today),
      said: c.due_hint,
      meeting: c.meeting,
      date: c.date,
      quote: c.quote,
      due: statedDue(c),
      old: isOld(c, today),
      key: keyOf(c)
    }
    ;(mine ? yours : theirs).push(row)
  }
  // A stated date first, the earliest; then the newest said.
  const order = (a: PromiseRow, b: PromiseRow): number => (a.due || '9').localeCompare(b.due || '9') || newestFirst(a, b)
  return { yours: yours.sort(order), theirs: theirs.sort(order) }
}

export function lastMet(deal: Pick<Deal, 'meetingDays' | 'meetings'>): string {
  const days = [...(deal.meetingDays ?? []), ...(deal.meetings ?? []).map((m) => m.date)].filter(Boolean)
  return days.sort().pop() ?? ''
}

interface Ranked extends TodoRow {
  /** 0 has a date, 1 is something on an account met lately, 2 is the rest. */
  tier: number
}

function dealRow(data: DashboardData, deal: Deal, today: string, metLately: boolean): Ranked | null {
  const sourced = (deal.commitments ?? []).filter((c) => c.meeting).sort(newestFirst)
  const base = { bid: deal.bid_id, account: deal.account || deal.display_name, due: '', key: '' }
  const fromPromise = (kind: TodoKind, tier: number, c: Commitment, text: string): Ranked => ({
    ...base,
    kind,
    tier,
    text,
    days: daysSince(c.date, today),
    said: c.due_hint,
    due: statedDue(c),
    key: keyOf(c),
    meeting: c.meeting,
    date: c.date,
    quote: c.quote,
    words: c.text
  })
  const open = sourced.filter((c) => c.status === 'open')
  const due = open
    .filter((c) => statedDue(c) && statedDue(c) <= addDays(today, DUE_SOON_DAYS))
    .sort((a, b) => statedDue(a).localeCompare(statedDue(b)))[0]
  if (due) return fromPromise('due', 0, due, `${promiser(due.by)} promised: ${due.text}`)

  const state = (): Ranked | null => {
    const tier = metLately ? 1 : 2
    const broken = sourced.find((c) => c.status === 'broken')
    if (broken) return fromPromise('broken', tier, broken, `Not kept: ${broken.text}`)
    const latest = chronological((data.calls ?? []).filter((c) => c.dealBid === deal.bid_id && c.category === 'sales' && isAnalysed(c))).pop()
    const objection = latest?.objections.find((o) => o.resolved === 'open')
    if (latest && objection) {
      const text = `Open objection: ${objection.objection}`
      return { ...base, kind: 'objection', tier, text, days: null, said: '', meeting: latest.file, date: latest.date, quote: objection.quote, words: objection.objection }
    }
    const owed = open.find((c) => !isOld(c, today))
    const quiet = daysSince(lastMet(deal), today)
    if (owed && quiet !== null && quiet > QUIET_DAYS) {
      return { ...fromPromise('quiet', tier, owed, `${promiser(owed.by)} promised: ${owed.text}`), days: quiet }
    }
    return null
  }
  const stated = state()
  if (stated?.tier === 1) return stated
  const mine = open.find((c) => isYours(c.by) && !isOld(c, today))
  return mine ? fromPromise('yours', 2, mine, `You promised: ${mine.text}`) : stated
}

/**
 * One row per open deal, ordered by what can be acted on now: a stated date, then what stands on accounts met in
 * the last thirty days, then the rest. The first lines hold at most two of a kind.
 */
export function todoRows(data: DashboardData, today: string): { first: TodoRow[]; rest: TodoRow[] } {
  const lately = addDays(today, -RECENT_DAYS)
  const metLately = new Set<string>()
  const met = (name: string, day: string): void => {
    if (dayOf(day) >= lately) metLately.add(slug(name))
  }
  for (const a of data.accounts) for (const m of a.meetings ?? []) met(a.name, m.date)
  for (const d of data.deals) met(d.account || d.display_name, lastMet(d))

  const rows = data.deals
    .filter((d) => d.outcome === 'open')
    .map((d) => dealRow(data, d, today, metLately.has(slug(d.account || d.display_name))))
    .filter((r): r is Ranked => r !== null)
    .sort((a, b) => a.tier - b.tier || RANK[a.kind] - RANK[b.kind] || (a.kind === 'due' ? a.due.localeCompare(b.due) : newestFirst(a, b)))
  const first: TodoRow[] = []
  const rest: TodoRow[] = []
  const used: Partial<Record<TodoKind, number>> = {}
  for (const r of rows) {
    const n = used[r.kind] ?? 0
    if (first.length < FIRST_ROWS && n < PER_KIND) {
      used[r.kind] = n + 1
      first.push(r)
    } else rest.push(r)
  }
  return { first, rest }
}

/** Promises open longer than sixty days with no date said, the oldest first. */
export function olderPromises({ yours, theirs }: { yours: PromiseRow[]; theirs: PromiseRow[] }): PromiseRow[] {
  return [...yours, ...theirs].filter((p) => p.old).sort(oldestFirst)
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
