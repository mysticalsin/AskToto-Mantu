import type { BrainRead } from './brainAdapter.ts'
import { slug } from './slug.ts'
import { localDay } from '../../../src/shared/brain-decision-labels'
import { dayOf } from './dates.ts'

/**
 * Going-Cold engine (innovation #8) — the graph learns time.
 *
 * Every relationship node (person / account / deal) gets a freshness read from its own meeting
 * history: when it was last touched, how many days quiet, and a fresh / cooling / cold tier. The
 * graph fades what's going cold so entropy is VISIBLE, the rail names the coldest relationships
 * worth saving, and each row says what is still owed, or the last meeting when nothing is.
 *
 * Structural risk reads from the same graph: single-threaded deals (every deal at an account where
 * only one human is mapped hangs on one thread) and unmapped accounts (zero humans known — the
 * "unexplored region" the ideation doc called out). All facts, no predictions. Pure; `now` injected.
 */

const DAY = 24 * 60 * 60 * 1000
export type Freshness = 'fresh' | 'cooling' | 'cold'

export interface TouchInfo {
  lastTouch: string // ISO date of the most recent meeting ('' when none dated)
  daysQuiet: number
  freshness: Freshness
}

export interface ColdRailRow {
  nodeId: string
  label: string
  type: 'person' | 'account'
  account?: string
  daysQuiet: number
  hook: string // what is still owed, or the last meeting; never advice
}

export interface GoingCold {
  /** node id → freshness (only nodes with at least one dated meeting appear). */
  touch: Map<string, TouchInfo>
  /** Coldest relationships first — people/accounts quiet ≥ cooling threshold. */
  rail: ColdRailRow[]
  /** Deal node ids whose account has ≤ 1 mapped person — the whole deal hangs on one thread. */
  singleThreaded: Set<string>
  /** Account node ids with zero mapped people — unexplored region. */
  unmapped: Set<string>
}

export const FRESH_DAYS = 14
export const COOLING_DAYS = 45

export function freshnessOf(daysQuiet: number): Freshness {
  if (daysQuiet <= FRESH_DAYS) return 'fresh'
  if (daysQuiet <= COOLING_DAYS) return 'cooling'
  return 'cold'
}


/**
 * Parses a leading `YYYY-MM-DD` off a date string as a UTC midnight timestamp, rejecting anything
 * that isn't a real calendar date (mirrors momentum.ts's / ledgerstats.ts's parseDateUTC — duplicated
 * rather than shared so this file stays a standalone, dependency-free unit like those two).
 */
function parseDateUTC(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const t = Date.UTC(year, month - 1, day)
  const check = new Date(t)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return t
}

function touchOf(meetings: Array<{ date: string; title?: string }> | undefined, now: number): TouchInfo | null {
  const dated = (meetings ?? []).filter((m) => m.date)
  if (dated.length === 0) return null
  const last = dated.reduce((a, b) => (a.date > b.date ? a : b))
  const day = dayOf(last.date)
  const t = parseDateUTC(day)
  if (t === null) return null
  // Calendar days, from the person's own today.
  const daysQuiet = Math.max(0, Math.round((Date.parse(`${localDay(new Date(now))}T00:00:00Z`) - t) / DAY))
  return { lastTouch: day, daysQuiet, freshness: freshnessOf(daysQuiet) }
}

type Commitment = { text: string; by: string; status: string }

/** What is still owed, or the last meeting when nothing is. Facts only: no advice, and nobody is lent
 *  another person's promise (the caller passes only this entity's own open commitments).
 *  `by` is a freeform string, so the 'you'/'them' sentinels are compared case-insensitively. */
function hookFor(openCommitments: Commitment[], lastTitle: string): string {
  const yours = openCommitments.find((c) => c.by.toLowerCase() === 'you')
  if (yours) return `You still owe them: ${yours.text}.`
  const theirs = openCommitments[0]
  if (theirs) {
    const theirsIsThem = theirs.by.toLowerCase() === 'them'
    const who = theirsIsThem ? 'They' : theirs.by
    return `${who} still owe${theirsIsThem ? '' : 's'} you: ${theirs.text}.`
  }
  return lastTitle ? `No open promise. Last meeting: "${lastTitle}".` : 'No open promise.'
}

export function buildGoingCold(b: BrainRead, now: number): GoingCold {
  const touch = new Map<string, TouchInfo>()
  const rail: ColdRailRow[] = []
  const deals = b.deals ?? []
  const accounts = b.accounts ?? []
  const people = b.people ?? []

  // Canonical account id lookup: maps stable id, current name slug, and any historical alias slug
  // to the account's stable entity id so renames never orphan deals/people/hooks/structural risks.
  const accountIdByAlias = new Map<string, string>()
  for (const a of accounts) {
    const accId = a.id || slug(a.name)
    if (!accId) continue
    accountIdByAlias.set(accId, accId)
    const nameSlug = slug(a.name)
    if (nameSlug && !accountIdByAlias.has(nameSlug)) accountIdByAlias.set(nameSlug, accId)
  }
  for (const a of accounts) {
    const accId = a.id || slug(a.name)
    if (!accId) continue
    for (const al of a.aliases ?? []) {
      const alSlug = slug(al)
      if (alSlug && !accountIdByAlias.has(alSlug)) accountIdByAlias.set(alSlug, accId)
    }
  }
  const resolveAccountKey = (name: string): string => {
    const s = slug(name)
    return accountIdByAlias.get(s) ?? accountIdByAlias.get(name) ?? s
  }

  // Open commitments grouped by canonical account id (via that account's deals) — fuel for re-engagement hooks.
  const openByAccount = new Map<string, Commitment[]>()
  for (const d of deals) {
    // Legacy shape: a commitment written before `status` existed has no key at all — the schema
    // itself defaults a missing status to 'open' (LedgerCommitmentSchema, brain.ts), so mirror that
    // here rather than silently treating undefined as "not open".
    const open = (d.commitments ?? []).filter((c) => (c.status ?? 'open') === 'open')
    if (!open.length || !d.account) continue
    const key = resolveAccountKey(d.account)
    openByAccount.set(key, [...(openByAccount.get(key) ?? []), ...open])
  }

  for (const a of accounts) {
    const t = touchOf(a.meetings, now)
    if (!t) continue
    const accId = a.id || slug(a.name)
    const id = `account:${accId}`
    touch.set(id, t)
    if (t.freshness !== 'fresh') {
      const lastTitle = [...(a.meetings ?? [])].filter((m) => m.date).sort((x, y) => x.date.localeCompare(y.date)).pop()?.title ?? ''
      rail.push({
        nodeId: id,
        label: a.name,
        type: 'account',
        daysQuiet: t.daysQuiet,
        hook: hookFor(openByAccount.get(accId) ?? [], lastTitle)
      })
    }
  }

  for (const p of people) {
    const t = touchOf(p.meetings, now)
    if (!t) continue
    const personId = p.id || slug(p.name)
    const id = `person:${personId}`
    touch.set(id, t)
    if (t.freshness !== 'fresh') {
      // Same legacy-status fallback as the deal-level pool above.
      const own = (p.commitments ?? []).filter((c) => (c.status ?? 'open') === 'open')
      const lastTitle = [...(p.meetings ?? [])].filter((m) => m.date).sort((x, y) => x.date.localeCompare(y.date)).pop()?.title ?? ''
      rail.push({ nodeId: id, label: p.name, type: 'person', account: p.account ?? undefined, daysQuiet: t.daysQuiet, hook: hookFor(own, lastTitle) })
    }
  }

  for (const d of deals) {
    const t = touchOf(d.meetings, now)
    if (t) touch.set(`deal:${d.id || slug(d.name)}`, t)
  }

  rail.sort((a, b2) => b2.daysQuiet - a.daysQuiet)

  // Structural risk: how many humans are mapped at each account? Keyed by canonical account id,
  // resolving current name and aliases so casing/punctuation drift or renames never orphan counts.
  const peopleAtAccount = new Map<string, number>()
  for (const p of people) {
    if (!p.account) continue
    const k = resolveAccountKey(p.account)
    peopleAtAccount.set(k, (peopleAtAccount.get(k) ?? 0) + 1)
  }
  const singleThreaded = new Set<string>()
  for (const d of deals) {
    if (d.outcome !== 'open' || !d.account) continue
    if ((peopleAtAccount.get(resolveAccountKey(d.account)) ?? 0) <= 1) singleThreaded.add(`deal:${d.id || slug(d.name)}`)
  }
  const unmapped = new Set<string>()
  for (const a of accounts) {
    const accId = a.id || slug(a.name)
    if ((peopleAtAccount.get(accId) ?? 0) === 0) unmapped.add(`account:${accId}`)
  }

  return { touch, rail, singleThreaded, unmapped }
}
