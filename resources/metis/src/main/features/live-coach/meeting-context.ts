import {
  COACH_CONTEXT_BUDGET_MS,
  COACH_CONTEXT_CACHE_MS,
  COACH_NEWS_GAP,
  COACH_NEWS_SOURCE_IDS,
  noHistoryLine,
  type CoachMeetingContext
} from '@shared/live-coach/meeting-context'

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
    if (own.has(domain) || PUBLIC_MAIL.has(label)) continue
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
    if (kept.length >= 3) break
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
      return { date: clip(meeting.date || 'undated', 40), recap: clip(meeting.title, 140), followUps: open.slice(0, 3) }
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
}

/**
 * One brain read per meeting, reused until it expires. A read that passes the budget answers unavailable
 * and keeps the result if it arrives later. An older read cannot replace a newer one.
 */
export function createCoachContextReader(deps: {
  load?: () => Promise<CoachContextLoad>
  now: () => number
  /** Identifies the meeting. A different key never reuses the previous account. */
  key?: () => string | Promise<string>
  /** One meeting per get. The cache key and the load both close over that meeting. */
  session?: () => Promise<{ key: string; load: () => Promise<CoachContextLoad> }>
  /** Fires when a read for `key` finishes. `queryTitle` is the calendar subject of that load. */
  onValue?: (value: CoachMeetingContext, key: string, queryTitle: string) => void
  budgetMs?: number
  cacheMs?: number
}): CoachContextReader {
  const budgetMs = deps.budgetMs ?? COACH_CONTEXT_BUDGET_MS
  const cacheMs = deps.cacheMs ?? COACH_CONTEXT_CACHE_MS
  let gen = 0
  let cached: { at: number; key: string; subject: string; value: CoachMeetingContext } | null = null
  /** The read that already passed the budget. A later ask for the same meeting waits on it. */
  let lateJob: Promise<CoachContextLoad> | null = null
  let lateKey = ''
  const fresh = (now: number, key: string): boolean =>
    cached !== null &&
    cached.key === key &&
    now >= cached.at &&
    now - cached.at <= cacheMs &&
    cached.value.kind !== 'unavailable'
  const store = (stamp: number, key: string, value: CoachMeetingContext, queryTitle: string): CoachMeetingContext => {
    if (stamp !== gen) return value
    if (value.kind !== 'unavailable') cached = { at: deps.now(), key, subject: queryTitle, value }
    deps.onValue?.(value, key, queryTitle)
    return value
  }
  const open = async (): Promise<{ key: string; load: () => Promise<CoachContextLoad> }> => {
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
    async get() {
      const now = deps.now()
      const stamp = ++gen
      let opened: { key: string; load: () => Promise<CoachContextLoad> }
      try {
        opened = await open()
      } catch {
        if (stamp === gen) deps.onValue?.({ kind: 'unavailable' }, '', '')
        return { kind: 'unavailable' }
      }
      const key = opened.key
      if (stamp !== gen) {
        try {
          const loaded = await opened.load()
          return assembleCoachContext(loaded.library, loaded.query, loaded.news)
        } catch {
          return { kind: 'unavailable' }
        }
      }
      if (fresh(now, key) && cached) {
        deps.onValue?.(cached.value, key, cached.subject)
        return cached.value
      }
      if (lateKey !== key) lateJob = null
      lateKey = key
      const job = lateJob ?? Promise.resolve().then(() => opened.load())
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), budgetMs)
      })
      try {
        const first = await Promise.race([job.then((value) => ({ value })).catch(() => 'fail' as const), late])
        if (first === 'late') {
          lateJob = job
          void job.then(
            (value) => {
              if (stamp === gen) {
                store(stamp, key, assembleCoachContext(value.library, value.query, value.news), value.query.title)
              }
            },
            () => undefined
          )
          void job.finally(() => {
            if (lateJob === job) lateJob = null
          })
          const hit = cached?.key === key ? cached : null
          const answer = hit ? hit.value : ({ kind: 'unavailable' } as const)
          if (stamp === gen) deps.onValue?.(answer, key, hit ? hit.subject : '')
          return answer
        }
        if (lateJob === job) lateJob = null
        if (first === 'fail') {
          if (stamp === gen) deps.onValue?.({ kind: 'unavailable' }, key, '')
          return { kind: 'unavailable' }
        }
        const built = assembleCoachContext(first.value.library, first.value.query, first.value.news)
        const queryTitle = first.value.query.title
        if (stamp !== gen) {
          return cached && cached.key === key && cached.value.kind !== 'unavailable' ? cached.value : built
        }
        return store(stamp, key, built, queryTitle)
      } catch {
        return { kind: 'unavailable' }
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  }
}
