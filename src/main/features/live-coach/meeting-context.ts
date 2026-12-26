import { isInternalMantuDomain } from '@shared/mantu-domains'
import { isConsumerMailDomain } from '@shared/consumer-mail'
import {
  COACH_CONTEXT_BUDGET_MS,
  COACH_CONTEXT_CACHE_MS,
  COACH_NEWS_GAP,
  COACH_NEWS_SOURCE_IDS,
  noHistoryLine,
  type CoachMeetingContext
} from '@shared/live-coach/meeting-context'
import { coachDay } from '@shared/live-coach/coach-day'

const PUBLIC_MAIL = new Set([
  'gmail',
  'googlemail',
  'outlook',
  'hotmail',
  'live',
  'yahoo',
  'icloud',
  'me',
  'msn',
  'aol'
])
const TWO_PART = new Set(['co.uk', 'com.au', 'co.nz', 'com.br', 'co.jp', 'co.za'])
const GENERIC = /^(quarterly|review|sync|weekly|call|meeting|intro|check-in|check)$/i
const MIN_CHARS = 3

export interface CoachContextAccount {
  id: string
  name: string
  aliases: readonly string[]
  sector: string
}
export interface CoachContextPerson {
  name: string
  role: string | null
}
export interface CoachContextDeal {
  name: string
  stage: string
  outcome: 'open' | 'won' | 'lost'
}
export interface CoachContextMeeting {
  file: string
  date: string
  title: string
}
export interface CoachContextFollowUp {
  meetingFile: string
  text: string
}
export interface CoachContextWin {
  accountId: string
  sector: string
  text: string
  source: string
}
export interface CoachContextNews {
  text: string
  source: string
  sourceId: string
  date: string | null
}
export interface CoachContextLibrary {
  accounts: readonly CoachContextAccount[]
  peopleByAccount: Readonly<Record<string, readonly CoachContextPerson[]>>
  dealsByAccount: Readonly<Record<string, readonly CoachContextDeal[]>>
  meetingsByAccount: Readonly<Record<string, readonly CoachContextMeeting[]>>
  followUpsByAccount: Readonly<Record<string, readonly CoachContextFollowUp[]>>
  wins: readonly CoachContextWin[]
  /** Meeting files the brief must not mention. */
  hiddenFiles?: ReadonlySet<string>
  /** Slug of a former name to the account id. Journal aliases win when the caller builds the map. */
  aliasToAccount?: ReadonlyMap<string, string>
}
export interface CoachContextQuery {
  title: string
  orgs: readonly string[]
  domains: readonly string[]
  ownDomains: readonly string[]
}
export interface CoachContextLoad {
  library: CoachContextLibrary
  query: CoachContextQuery
  news: readonly CoachContextNews[] | null
  /** The settings could not be read. The answer is unavailable, never "no history", and is not cached. */
  unreadable?: boolean
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${line.slice(0, max - 3).trimEnd()}...`
}
const slug = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
const pad = (text: string): string => {
  const body = slug(text).replace(/-/g, ' ').trim()
  return body ? ` ${body} ` : ''
}

function hostOf(entry: string): string | null {
  const at = entry.lastIndexOf('@')
  const host = (at >= 0 ? entry.slice(at + 1) : entry).trim().toLowerCase().replace(/\.$/, '')
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) ? host : null
}
function registrable(host: string): string {
  const labels = host.split('.')
  const last2 = labels.slice(-2).join('.')
  return labels.slice(TWO_PART.has(last2) ? -3 : -2).join('.')
}

/** Attendee domains that are not the owner's and not a public mailbox. */
export function outsideDomains(query: CoachContextQuery): string[] {
  const own = new Set(
    query.ownDomains
      .map((entry) => hostOf(entry))
      .filter((host): host is string => host !== null)
      .map(registrable)
  )
  const out: string[] = []
  for (const entry of query.domains ?? []) {
    const host = hostOf(entry)
    if (!host) continue
    const domain = registrable(host)
    const label = domain.split('.')[0] ?? ''
    if (own.has(domain) || isInternalMantuDomain(host) || isConsumerMailDomain(host) || PUBLIC_MAIL.has(label)) continue
    if (!out.includes(domain)) out.push(domain)
  }
  return out
}

/**
 * The account for this meeting. Longest name, alias, attendee domain or alias-map key wins.
 * The owner's own domain and public mail never count. A miss is null, never a guess.
 */
export function resolveCoachAccount(
  accounts: readonly CoachContextAccount[] | null | undefined,
  query: CoachContextQuery,
  aliasToAccount?: ReadonlyMap<string, string> | null
): CoachContextAccount | null {
  if (!accounts || !Array.isArray(accounts) || !query) return null
  const list = accounts.filter((account) => account && account.id && account.name)
  const hay = [pad(query.title ?? ''), ...(query.orgs ?? []).map((org) => pad(org))].filter(Boolean)
  const domains = outsideDomains(query)
  const best: { account: CoachContextAccount | null; score: number } = { account: null, score: 0 }
  const take = (account: CoachContextAccount | undefined, score: number): void => {
    if (!account || score < MIN_CHARS) return
    if (!best.account || score > best.score) {
      best.account = account
      best.score = score
    }
  }
  const byId = (id: string): CoachContextAccount | undefined => list.find((account) => account.id === id)
  for (const account of list) {
    for (const name of [account.name, ...(account.aliases ?? [])]) {
      const raw = name.trim().toLowerCase()
      const needle = pad(name)
      const plain = needle.trim()
      if (plain.length >= MIN_CHARS && hay.some((line) => line.includes(needle))) take(account, plain.length)
      if (raw.length >= MIN_CHARS && domains.some((domain) => domain === raw || domain.split('.')[0] === raw))
        take(account, raw.length + 20)
    }
  }
  if (aliasToAccount) {
    const title = pad(query.title ?? '')
    for (const [key, id] of aliasToAccount) {
      const words = pad(key.replace(/-/g, ' '))
      if (words.trim().length >= MIN_CHARS && title.includes(words)) take(byId(id), words.trim().length)
      for (const domain of domains) {
        if (key === slug(domain) || key === slug(domain.split('.')[0] ?? '')) take(byId(id), key.length + 20)
      }
    }
  }
  return best.account
}

function companyWords(name: string): string[] {
  return name
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0)
}

/** True when every word of `lead` is the same leading run in `full`. */
function wordsLead(lead: readonly string[], full: readonly string[]): boolean {
  if (lead.length === 0 || lead.length > full.length) return false
  return lead.every((word, index) => word === full[index])
}

/**
 * True when a cached intel brief names this account. Equal names match, and so does a run of whole
 * words at the start of the other name. A piece of one word, such as Wind inside Northwind, does not.
 */
export function newsMatchesCompany(heldCompany: string, accountName: string): boolean {
  const held = companyWords(heldCompany)
  const account = companyWords(accountName)
  const heldText = held.join(' ')
  const accountText = account.join(' ')
  if (heldText.length < MIN_CHARS || accountText.length < MIN_CHARS) return false
  if (heldText === accountText) return true
  return held.length <= account.length ? wordsLead(held, account) : wordsLead(account, held)
}

export function companyGuess(query: CoachContextQuery): string | null {
  const domains = outsideDomains(query)
  const label = domains[0]?.split('.')[0] ?? ''
  const words = (query.title ?? '').split(/\s+/).filter(Boolean)
  if (label.length >= MIN_CHARS) {
    const at = words.findIndex((word) => slug(word) === slug(label))
    if (at >= 0) {
      const slice = words.slice(at, at + 3)
      while (slice.length > 1 && GENERIC.test(slice[slice.length - 1] ?? '')) slice.pop()
      const name = slice.join(' ').trim()
      if (name.length >= MIN_CHARS) return clip(name, 80)
    }
    return clip(label.slice(0, 1).toUpperCase() + label.slice(1), 80)
  }
  for (const org of query.orgs ?? []) {
    const name = org.trim()
    if (slug(name).length < MIN_CHARS) continue
    if (query.ownDomains.some((domain) => slug(domain).includes(slug(name)))) continue
    return clip(name.slice(0, 1).toUpperCase() + name.slice(1), 80)
  }
  return null
}

const newsOf = (
  news: readonly CoachContextNews[] | null
): { news: { text: string; source: string; date: string | null }[]; newsGap: typeof COACH_NEWS_GAP | null } => {
  if (news == null) return { news: [], newsGap: COACH_NEWS_GAP }
  const allowed = new Set<string>(COACH_NEWS_SOURCE_IDS)
  const kept: { text: string; source: string; date: string | null }[] = []
  for (const item of news) {
    const text = clip(item?.text ?? '', 180)
    const source = clip(item?.source ?? '', 80)
    if (!text || !source || !allowed.has(item?.sourceId ?? '')) continue
    kept.push({ text, source, date: item.date?.trim() ? clip(item.date, 40) : null })
    if (kept.length >= 5) break
  }
  return { news: kept, newsGap: null }
}

/** Account, people, open deals, past meetings, one win, and cached news. Never invents a fact. */
export function assembleCoachContext(
  library: CoachContextLibrary | null | undefined,
  query: CoachContextQuery,
  news: readonly CoachContextNews[] | null
): CoachMeetingContext {
  try {
    const reported = newsOf(news)
    if (!library || !Array.isArray(library.accounts) || !query) return { kind: 'empty', newsGap: reported.newsGap }
    const hidden = library.hiddenFiles ?? new Set<string>()
    const account = resolveCoachAccount(library.accounts, query, library.aliasToAccount)
    if (!account) {
      const company = companyGuess(query)
      const line = company ? noHistoryLine(company) : null
      if (line && company) return { kind: 'none', company, line, newsGap: reported.newsGap }
      return { kind: 'empty', newsGap: reported.newsGap }
    }
    const people = (library.peopleByAccount?.[account.id] ?? [])
      .map((person) => ({
        name: clip(person.name ?? '', 80),
        role: person.role?.trim() ? clip(person.role, 80) : null
      }))
      .filter((person) => person.name)
      .slice(0, 8)
    const deals = (library.dealsByAccount?.[account.id] ?? [])
      .filter((deal) => deal.outcome === 'open' && deal.name.trim())
      .slice(0, 3)
      .map((deal) => ({ name: clip(deal.name, 120), stage: clip(deal.stage || 'Open', 40) }))
    const meetings = [...(library.meetingsByAccount?.[account.id] ?? [])]
      .filter((meeting) => meeting.title.trim() && !hidden.has(meeting.file))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, 4)
    const followUps = library.followUpsByAccount?.[account.id] ?? []
    const shown = meetings.map((meeting) => {
      const seen = new Set<string>()
      const open = followUps.flatMap((item) => {
        if (item.meetingFile !== meeting.file) return []
        const text = clip(item.text ?? '', 140)
        const key = text.toLowerCase()
        if (!text || seen.has(key)) return []
        seen.add(key)
        return [text]
      })
      return {
        date: clip(coachDay(meeting.date) || 'undated', 40),
        recap: clip(meeting.title, 140),
        followUps: open.slice(0, 3)
      }
    })
    const ownWins = library.wins.filter((win) => win.accountId === account.id && win.text.trim())
    const peer =
      ownWins.length > 0 || !account.sector || account.sector === 'other'
        ? []
        : library.wins.filter((win) => win.accountId !== account.id && win.sector === account.sector && win.text.trim())
    const wins = (ownWins.length > 0 ? ownWins : peer).slice(0, 1).map((win) => ({
      text: clip(win.text, 180),
      source: clip(win.source || 'Notes', 80)
    }))
    return {
      kind: 'ready',
      company: clip(account.name, 80),
      accountId: account.id,
      people,
      deals,
      meetings: shown,
      wins,
      news: reported.news,
      newsGap: reported.newsGap
    }
  } catch {
    return { kind: 'unavailable' }
  }
}

export interface CoachContextReader {
  get(): Promise<CoachMeetingContext>
  /** Drops the cache and every read still in flight. */
  reset(): void
}

type ContextSlot = {
  at: number
  key: string
  value: CoachMeetingContext
  title: string
  generation: number
}
type Flight = { promise: Promise<CoachMeetingContext | null> }

const UNAVAILABLE: CoachMeetingContext = { kind: 'unavailable' }
const MAX_SLOTS = 8

/**
 * Single flight: one brain read per (session generation, meeting key). A caller past the budget gets the
 * last published context for the SAME meeting key, or a loading state for a new meeting (never another
 * meeting's account), and the read keeps running. When it finishes it is stored if the session generation
 * and epoch still match, reported through onSettled, and through onValue if it is the meeting last asked
 * for. Only a definitive answer is cached. Unavailable and errors never are.
 */
export function createCoachContextReader(deps: {
  load?: () => Promise<CoachContextLoad>
  now: () => number
  /** Identifies the meeting. */
  key?: () => string | Promise<string>
  /** One meeting per get. The cache key and the load both close over that meeting. */
  session?: () => Promise<{ key: string; load: () => Promise<CoachContextLoad>; label?: string }>
  /** Fires when a read for `key` finishes or falls back. `queryTitle` is the calendar subject of that load. */
  onValue?: (value: CoachMeetingContext, key: string, queryTitle: string) => void
  /** Fires once for every read that finishes in the same session, whether or not its meeting is the latest. */
  onSettled?: (value: CoachMeetingContext, key: string, queryTitle: string) => void
  /** A different number is a cache miss. The previous account is never replayed. */
  generation?: () => number
  budgetMs?: number
  cacheMs?: number
}): CoachContextReader {
  const budgetMs = deps.budgetMs ?? COACH_CONTEXT_BUDGET_MS
  const cacheMs = deps.cacheMs ?? COACH_CONTEXT_CACHE_MS
  const generation = (): number => deps.generation?.() ?? 0
  let epoch = 0
  let stamp = 0
  let latest = ''
  const slots = new Map<string, ContextSlot>()
  const flights = new Map<string, Flight>()
  const flightKey = (sessionGeneration: number, key: string): string => `${sessionGeneration}\n${key}`
  const sameSession = (sessionGeneration: number, readEpoch: number): boolean =>
    readEpoch === epoch && generation() === sessionGeneration
  const freshSlot = (fk: string, now: number): ContextSlot | null => {
    const slot = slots.get(fk)
    return slot && now >= slot.at && now - slot.at <= cacheMs ? slot : null
  }
  const remember = (fk: string, slot: ContextSlot): void => {
    slots.delete(fk)
    slots.set(fk, slot)
    while (slots.size > MAX_SLOTS) {
      const oldest = slots.keys().next().value
      if (oldest === undefined) break
      slots.delete(oldest)
    }
  }
  const readOnce = async (
    load: () => Promise<CoachContextLoad>
  ): Promise<{ value: CoachMeetingContext; title: string }> => {
    try {
      const loaded = await load()
      if (loaded.unreadable) return { value: UNAVAILABLE, title: '' }
      return { value: assembleCoachContext(loaded.library, loaded.query, loaded.news), title: loaded.query.title }
    } catch {
      return { value: UNAVAILABLE, title: '' }
    }
  }
  const start = (
    fk: string,
    key: string,
    load: () => Promise<CoachContextLoad>,
    sessionGeneration: number,
    readEpoch: number
  ): Flight => {
    const flight: Flight = {
      promise: readOnce(load).then(({ value, title }) => {
        if (flights.get(fk) === flight) flights.delete(fk)
        if (!sameSession(sessionGeneration, readEpoch)) return null
        if (value.kind !== 'unavailable') {
          remember(fk, { at: deps.now(), key, value, title, generation: sessionGeneration })
        }
        deps.onSettled?.(value, key, title)
        if (latest === fk) deps.onValue?.(value, key, title)
        return value
      })
    }
    flights.set(fk, flight)
    return flight
  }
  const open = async (): Promise<{ key: string; load: () => Promise<CoachContextLoad>; label?: string }> => {
    if (deps.session) return deps.session()
    const key = await Promise.resolve(deps.key?.() ?? '')
    const load =
      deps.load ??
      (async () => {
        throw new Error('coach context has no load')
      })
    return { key, load }
  }
  return {
    reset() {
      epoch += 1
      stamp += 1
      latest = ''
      slots.clear()
      flights.clear()
    },
    async get() {
      const now = deps.now()
      const mine = ++stamp
      const readEpoch = epoch
      const sessionGeneration = generation()
      let opened: { key: string; load: () => Promise<CoachContextLoad>; label?: string }
      try {
        opened = await open()
      } catch {
        if (mine === stamp && sameSession(sessionGeneration, readEpoch)) deps.onValue?.(UNAVAILABLE, '', '')
        return UNAVAILABLE
      }
      if (!sameSession(sessionGeneration, readEpoch)) return UNAVAILABLE
      const { key } = opened
      const fk = flightKey(sessionGeneration, key)
      if (mine === stamp) latest = fk
      const hit = freshSlot(fk, now)
      if (hit) {
        if (latest === fk) deps.onValue?.(hit.value, hit.key, hit.title)
        return hit.value
      }
      const flight = flights.get(fk) ?? start(fk, key, opened.load, sessionGeneration, readEpoch)
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), budgetMs)
      })
      try {
        const raced = await Promise.race([flight.promise, late])
        if (raced !== 'late') return raced ?? UNAVAILABLE
        if (!sameSession(sessionGeneration, readEpoch)) return UNAVAILABLE
        const held = slots.get(fk) ?? null
        const label = opened.label?.trim().slice(0, 120)
        const fallback: CoachMeetingContext = held
          ? held.value
          : label
            ? { kind: 'loading', title: label }
            : UNAVAILABLE
        if (latest === fk) deps.onValue?.(fallback, held ? held.key : key, held?.title ?? '')
        return fallback
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  }
}
