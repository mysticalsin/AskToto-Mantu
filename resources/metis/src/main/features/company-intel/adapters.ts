/**
 * adapters.ts: one adapter per source. Each is told the company (name, domain, ticker) and an http that can reach only
 * the hosts the adapter names. An adapter returns plain items with a source, a date and a link, or nothing. It makes
 * no claim of its own and holds no key: a source that needs one is a slot in the catalogue, with no adapter here.
 */
import {
  DEFAULT_PUBLISHERS,
  INTEL_NEWS_WINDOW_DAYS,
  INTEL_SOURCES,
  type CompanyRef,
  type IntelItem,
  type IntelSourceDef,
  type Publisher
} from '@shared/live-coach/company-intel'
import type { IntelHttp } from './http'
import {
  findFeedLinks,
  parseAshbyJobs,
  parseEdgarSubmissions,
  parseGdelt,
  parseGreenhouseJobs,
  parseHtmlProfile,
  parseLeverPostings,
  parseRss,
  parseWikipediaSummary,
  type JobPosting
} from './parse'
import { registrableDomain } from './resolve'

export interface AdapterContext {
  http: IntelHttp
  signal: AbortSignal
  /** Today, `YYYY-MM-DD`: the date a profile carries. */
  today: string
  nowMs: number
  /** The contact address for the SEC from the admin policy, or empty. The only value here a person's own setting cannot supply. */
  contact: string
  publishers: readonly Publisher[]
  /** True for an explicit user-triggered lookup (Company Prep / Settings test), false for background polling. */
  preview?: boolean
}

export interface IntelAdapter {
  def: IntelSourceDef
  /** The hosts this adapter may contact for this company, in the egress allowlist's own form (`*.x.com` allowed). */
  hosts(company: CompanyRef, publishers: readonly Publisher[]): string[]
  run(company: CompanyRef, ctx: AdapterContext): Promise<IntelItem[]>
}

const SOURCE = (id: string): IntelSourceDef => {
  const def = INTEL_SOURCES.find((s) => s.id === id)
  if (!def) throw new Error(`unknown intel source ${id}`)
  return def
}

const stemOf = (name: string): string =>
  name.replace(/\s+(inc|corp|corporation|ltd|limited|llc|gmbh|sas|sa|plc|ag|nv|bv|group|holdings)\.?$/i, '').trim()
const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const hostIn = (url: string, domains: readonly string[]): boolean => {
  try {
    const h = new URL(url).hostname.toLowerCase()
    return domains.some((d) => h === d || h.endsWith(`.${d}`))
  } catch {
    return false
  }
}
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Whole-word mention of the company in a headline or summary. */
export function mentions(text: string, company: CompanyRef): boolean {
  const stem = stemOf(company.name)
  return stem.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(stem)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
}

/** The feeds a person added in Settings are publishers too: named by their host, trusted for that registrable domain. */
export function publishersFrom(extraFeeds: readonly string[]): Publisher[] {
  const added: Publisher[] = []
  for (const feed of extraFeeds) {
    try {
      const u = new URL(feed)
      if (u.protocol !== 'https:') continue
      added.push({ name: u.hostname.replace(/^www\./, ''), domains: [registrableDomain(u.hostname)], feed: u.href })
    } catch {
      // not an address
    }
  }
  return [...DEFAULT_PUBLISHERS, ...added]
}

const item = (
  def: IntelSourceDef,
  kind: IntelItem['kind'],
  sourceName: string,
  f: Pick<IntelItem, 'title' | 'snippet' | 'url' | 'date'>
): IntelItem => ({
  sourceId: def.id,
  sourceName,
  tier: def.tier,
  kind,
  ...f
})

/** GDELT asks for one request every 5 seconds: a call that comes sooner is skipped, and the cache carries on. */
const GDELT_GAP_MS = 5_000
/** Fast per-request ceiling for GDELT so slow/rate-limited GDELT responses fall back to trusted media search in time. */
const GDELT_PROBE_MS = 1_500
/** Short grace window for GDELT during explicit preview once trusted media news has already arrived. */
const GDELT_PREVIEW_GRACE_MS = 350
const DAY_MS = 24 * 60 * 60_000
const WIRE_PUBLISHERS = new Set(['Business Wire', 'PR Newswire'])

const TRUSTED_MEDIA_SEARCH_DOMAINS = [
  'bbc.com',
  'forbes.com',
  'reuters.com',
  'bloomberg.com',
  'ft.com',
  'wsj.com',
  'cnbc.com',
  'apnews.com',
  'economist.com',
  'techcrunch.com',
  'theguardian.com',
  'lesechos.fr',
  'fortune.com'
] as const

function isFreshNewsDate(iso: string, nowMs: number): boolean {
  const at = Date.parse(`${iso}T00:00:00Z`)
  return Number.isFinite(at) && at <= nowMs + DAY_MS && nowMs - at <= INTEL_NEWS_WINDOW_DAYS * DAY_MS
}

function matchTrustedPublisher(
  entry: { sourceUrl?: string; sourceLabel?: string; link: string },
  publishers: readonly Publisher[]
): Publisher | null {
  // When <source url="..."> is present it is authoritative: an untrusted domain is never rescued by a spoofed label.
  if (entry.sourceUrl) return publishers.find((p) => hostIn(entry.sourceUrl as string, p.domains)) ?? null
  const byLink = publishers.find((p) => hostIn(entry.link, p.domains))
  if (byLink) return byLink
  const label = entry.sourceLabel?.trim().toLowerCase()
  return label ? (publishers.find((p) => p.name.toLowerCase() === label) ?? null) : null
}

function stripPublisherSuffix(title: string, labels: readonly (string | undefined)[]): string {
  const unique = [...new Set(labels.map((l) => l?.trim()).filter((l): l is string => Boolean(l)))].sort(
    (a, b) => b.length - a.length
  )
  for (const label of unique) {
    const stripped = title.replace(new RegExp(`\\s+[-|]\\s+${escapeRe(label)}$`, 'i'), '').trim()
    if (stripped.length >= 8 && stripped.length < title.length) return stripped
  }
  return title.trim()
}

async function searchTrustedMediaNews(
  company: CompanyRef,
  ctx: AdapterContext,
  def: IntelSourceDef
): Promise<IntelItem[]> {
  const stem = stemOf(company.name)
  if (stem.length < 2) return []
  const query = `"${stem}" (${TRUSTED_MEDIA_SEARCH_DOMAINS.map((d) => `site:${d}`).join(' OR ')})`
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`
  const res = await probe(ctx, url, REQUEST_MS)
  if (!res || res.status !== 200) return []
  const out: IntelItem[] = []
  for (const e of parseRss(res.text)) {
    if (!e.date || !/^https:\/\//i.test(e.link)) continue
    const pub = matchTrustedPublisher(e, ctx.publishers)
    if (!pub) continue
    if (!hostIn(e.link, ['news.google.com']) && !hostIn(e.link, pub.domains)) continue
    const title = stripPublisherSuffix(e.title, [e.sourceLabel, pub.name])
    if (!title || !mentions(title, company)) continue
    out.push(item(def, 'news', pub.name, { title, snippet: '', url: e.link, date: e.date }))
  }
  return out
}

function gdeltAdapter(): IntelAdapter {
  let last = Number.NEGATIVE_INFINITY
  const fetchGdelt = async (company: CompanyRef, ctx: AdapterContext, def: IntelSourceDef): Promise<IntelItem[]> => {
    const out: IntelItem[] = []
    const domains = ctx.publishers.flatMap((p) => p.domains)
    const query = `"${stemOf(company.name)}" (${domains.map((d) => `domainis:${d}`).join(' OR ')})`
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&maxrecords=25&format=json&timespan=3months&sort=datedesc`
    const res = await probe(ctx, url, GDELT_PROBE_MS)
    if (res && res.status === 200) {
      for (const e of parseGdelt(parseJson(res.text))) {
        const pub = ctx.publishers.find((p) => p.domains.some((d) => e.domain === d || e.domain.endsWith(`.${d}`)))
        if (!pub || !e.date || !hostIn(e.link, pub.domains)) continue
        out.push(item(def, 'news', pub.name, { title: e.title, snippet: '', url: e.link, date: e.date }))
      }
    }
    return out
  }
  return {
    def: SOURCE('gdelt-news'),
    hosts: () => ['api.gdeltproject.org', 'news.google.com'],
    async run(company, ctx) {
      if (!ctx.preview && ctx.nowMs - last < GDELT_GAP_MS) return []
      const def = SOURCE('gdelt-news')
      const canQueryGdelt = ctx.nowMs - last >= GDELT_GAP_MS
      if (canQueryGdelt) last = ctx.nowMs

      if (ctx.preview) {
        if (!canQueryGdelt) return searchTrustedMediaNews(company, ctx, def)
        // Explicit Company Prep preview: run trusted major-media search concurrently with GDELT instead of
        // waiting serially for GDELT's 1,500ms timeout, so BBC/Reuters/Bloomberg/Forbes/FT/CNBC/WSJ land ~1s faster.
        const gdeltAc = new AbortController()
        const onParentAbort = (): void => gdeltAc.abort()
        ctx.signal.addEventListener('abort', onParentAbort, { once: true })
        let graceTimer: ReturnType<typeof setTimeout> | undefined
        try {
          const gdeltPromise = fetchGdelt(company, { ...ctx, signal: gdeltAc.signal }, def)
          const mediaOut = await searchTrustedMediaNews(company, ctx, def)
          let gdeltOut: IntelItem[]
          if (mediaOut.length > 0) {
            gdeltOut = await Promise.race([
              gdeltPromise,
              new Promise<IntelItem[]>((resolve) => {
                graceTimer = setTimeout(() => {
                  gdeltAc.abort()
                  resolve([])
                }, GDELT_PREVIEW_GRACE_MS)
              })
            ])
          } else {
            gdeltOut = await gdeltPromise
          }
          return [...gdeltOut, ...mediaOut]
        } finally {
          if (graceTimer) clearTimeout(graceTimer)
          gdeltAc.abort()
          ctx.signal.removeEventListener('abort', onParentAbort)
        }
      }

      const gdeltOut = canQueryGdelt ? await fetchGdelt(company, ctx, def) : []
      const hasFreshMajorMedia = gdeltOut.some(
        (it) => !WIRE_PUBLISHERS.has(it.sourceName) && isFreshNewsDate(it.date, ctx.nowMs)
      )
      if (!hasFreshMajorMedia && !ctx.signal.aborted) {
        const mediaOut = await searchTrustedMediaNews(company, ctx, def)
        return [...gdeltOut, ...mediaOut]
      }
      return gdeltOut
    }
  }
}

const publisherFeeds: IntelAdapter = {
  def: SOURCE('publisher-feeds'),
  hosts: (_c, publishers) => publishers.flatMap((p) => (p.feed ? [new URL(p.feed).hostname] : [])),
  async run(company, ctx) {
    const feeds = ctx.publishers.filter((p): p is Publisher & { feed: string } => p.feed !== null)
    const lists = await Promise.all(
      feeds.map(async (pub) => {
        const res = await probe(ctx, pub.feed, REQUEST_MS)
        if (!res || res.status !== 200) return []
        return parseRss(res.text)
          .filter((e) => e.date && hostIn(e.link, pub.domains) && mentions(`${e.title} ${e.summary}`, company))
          .map((e) =>
            item(this.def, 'news', pub.name, {
              title: e.title,
              snippet: e.summary,
              url: e.link,
              date: e.date as string
            })
          )
      })
    )
    return lists.flat()
  }
}

const NEWSROOM_PATHS = ['/newsroom', '/press', '/news'] as const
const NEWSROOM_HOSTS = ['news', 'newsroom', 'press'] as const
const DIRECT_FEED_PATHS = ['/newsroom/rss-feed.rss', '/blog/feed.rss', '/feed/'] as const
/** One request's own limit. A host that never answers costs this much, not the whole source's time. */
const REQUEST_MS = 2_500

/** One request with its own time limit: slow or silent hosts end here as a null answer. */
async function probe(
  ctx: AdapterContext,
  url: string,
  ms = REQUEST_MS,
  maxBytes?: number
): Promise<{ status: number; text: string } | null> {
  const ac = new AbortController()
  const onAbort = (): void => ac.abort()
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ac.abort()
      resolve(null)
    }, ms)
  })
  try {
    return await Promise.race([
      ctx.http(url, { signal: ac.signal, ...(maxBytes !== undefined ? { maxBytes } : {}) }),
      late
    ])
  } finally {
    if (timer) clearTimeout(timer)
    ctx.signal.removeEventListener('abort', onAbort)
  }
}

/** A company named without an address: its plain `.com` is the one place to look, and is only ever read for a feed. */
export function guessDomain(name: string): string | null {
  const s = squash(stemOf(name))
  return /^[a-z0-9]{2,40}$/.test(s) ? `${s}.com` : null
}

const newsroom: IntelAdapter = {
  def: SOURCE('company-newsroom'),
  hosts: (c) => {
    const d = c.domain ?? guessDomain(c.name)
    return d ? [d, `*.${d}`] : []
  },
  async run(company, ctx) {
    const domain = company.domain ?? guessDomain(company.name)
    if (!domain) return []
    const own = [domain]
    const pages = ['/', ...NEWSROOM_PATHS]
      .map((p) => `https://${domain}${p}`)
      .concat(NEWSROOM_HOSTS.map((h) => `https://${h}.${domain}/`))
    const directFeeds = DIRECT_FEED_PATHS.map((p) => `https://${domain}${p}`)
    // Launch known direct RSS paths in parallel with HTML discovery instead of waiting 2.5s for slow/dead
    // subdomains to time out before probing direct feeds. Abort remaining slow probes as soon as a direct RSS
    // feed succeeds so major newsrooms (e.g. stripe.com, apple.com) finish in ~300ms instead of ~4,000ms.
    const sharedAc = new AbortController()
    const onParentAbort = (): void => sharedAc.abort()
    ctx.signal.addEventListener('abort', onParentAbort, { once: true })
    const raceCtx: AdapterContext = { ...ctx, signal: sharedAc.signal }
    try {
      const parseFeedItems = (text: string): IntelItem[] =>
        parseRss(text)
          .filter((e) => e.date && hostIn(e.link, own))
          .map((e) =>
            item(this.def, 'press', `${stemOf(company.name)} newsroom`, {
              title: e.title,
              snippet: e.summary,
              url: e.link,
              date: e.date as string
            })
          )
      const directPromises = directFeeds.map(async (feed) => {
        const res = await probe(raceCtx, feed, 1_500)
        if (!res || res.status !== 200) return [] as IntelItem[]
        return parseFeedItems(res.text)
      })
      const firstDirect = new Promise<IntelItem[] | null>((resolve) => {
        let remaining = directPromises.length
        let settled = false
        for (const p of directPromises) {
          void p.then((items) => {
            if (settled) return
            if (items.length > 0) {
              settled = true
              sharedAc.abort()
              resolve(items)
              return
            }
            remaining -= 1
            if (remaining === 0) resolve(null)
          })
        }
      })
      // Every page is tried at once: one that hangs or refuses must not hold back the one that has the feed.
      const pagesPromise = Promise.all(pages.map((url) => probe(raceCtx, url)))
      const directHit = await firstDirect
      if (directHit) {
        void pagesPromise.catch(() => undefined)
        return directHit
      }
      const answers = await pagesPromise
      if (answers.every((a) => a === null)) throw new Error('newsroom unreachable')
      const feeds: string[] = []
      answers.forEach((page, i) => {
        if (!page || page.status !== 200) return
        for (const f of findFeedLinks(page.text, pages[i] as string))
          if (hostIn(f, own) && !/comments/i.test(f) && !feeds.includes(f)) feeds.push(f)
      })
      const lists = await Promise.all(
        feeds.slice(0, 2).map(async (feed) => {
          const res = await probe(ctx, feed)
          if (!res || res.status !== 200) return []
          return parseFeedItems(res.text)
        })
      )
      const fromDiscovered = lists.find((l) => l.length > 0)
      if (fromDiscovered) return fromDiscovered
      // Fall back to the company's own already-fetched homepage/newsroom metadata when no RSS feed is published.
      for (let i = 0; i < answers.length; i++) {
        const page = answers[i]
        if (!page || page.status !== 200) continue
        const profile = parseHtmlProfile(page.text)
        if (!profile) continue
        return [
          item(this.def, 'profile', `${stemOf(company.name)} website`, {
            title: profile.title,
            snippet: profile.description,
            url: pages[i] as string,
            date: ctx.today
          })
        ]
      }
      return []
    } finally {
      sharedAc.abort()
      ctx.signal.removeEventListener('abort', onParentAbort)
    }
  }
}

const FORM_LABEL: Record<string, string> = {
  '8-K': 'Current report (8-K)',
  '10-K': 'Annual report (10-K)',
  '10-Q': 'Quarterly report (10-Q)',
  '6-K': 'Foreign issuer report (6-K)',
  '20-F': 'Annual report (20-F)',
  'S-1': 'Registration statement (S-1)',
  'DEF 14A': 'Proxy statement (DEF 14A)'
}
const CONTACT = /^[^\s@()]+@[^\s@()]+\.[^\s@()]+$/
const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json'
const TICKERS_MAX_BYTES = 4 * 1024 * 1024

interface TickerRow {
  cik: number
  ticker: string
  title: string
}

/** The contact the SEC asks readers to give. It comes from the admin policy only, never from a user's own profile. */
export const validContact = (contact: string): boolean => CONTACT.test(contact)

const TICKER_INDEX_MS = 24 * 60 * 60_000

function edgar(): IntelAdapter {
  let index: { at: number; rows: TickerRow[] } | null = null
  /** One download at a time: a second lookup shares it, so a failed one never overwrites a good one. */
  let loading: Promise<TickerRow[]> | null = null
  const download = async (ctx: Parameters<IntelAdapter['run']>[1], userAgent: string): Promise<TickerRow[]> => {
    // Independent abort controller so caller #1 cancelling never poisons the shared SEC ticker index for others.
    const ownAc = new AbortController()
    const timer = setTimeout(() => ownAc.abort(), 20_000)
    try {
      const res = await ctx.http(TICKERS_URL, { signal: ownAc.signal, maxBytes: TICKERS_MAX_BYTES, userAgent })
      const json = res && res.status === 200 ? (parseJson(res.text) as Record<string, unknown> | null) : null
      const rows =
        json && typeof json === 'object'
          ? Object.values(json).flatMap((r) => {
              const x = r as { cik_str?: unknown; ticker?: unknown; title?: unknown } | null
              return x && typeof x.cik_str === 'number' && typeof x.ticker === 'string' && typeof x.title === 'string'
                ? [{ cik: x.cik_str, ticker: x.ticker, title: x.title }]
                : []
            })
          : []
      // Only a file with rows is kept: a timeout or an unusable answer leaves nothing, so the next lookup tries again.
      if (rows.length > 0) index = { at: ctx.nowMs, rows }
      return rows
    } finally {
      clearTimeout(timer)
    }
  }
  const waitRows = (p: Promise<TickerRow[]>, signal: AbortSignal): Promise<TickerRow[]> => {
    if (signal.aborted) return Promise.resolve([])
    return new Promise<TickerRow[]>((resolve) => {
      const onAbort = (): void => resolve([])
      signal.addEventListener('abort', onAbort, { once: true })
      p.then(
        (rows) => {
          signal.removeEventListener('abort', onAbort)
          resolve(rows)
        },
        () => {
          signal.removeEventListener('abort', onAbort)
          resolve([])
        }
      )
    })
  }
  return {
    def: SOURCE('sec-edgar'),
    hosts: () => ['www.sec.gov', 'data.sec.gov'],
    async run(company, ctx) {
      // The SEC blocks readers that do not say who they are. With no admin-set contact there is no call.
      if (!validContact(ctx.contact)) return []
      const userAgent = `Metis-CompanyIntel/1.0 (${ctx.contact})`
      const rows =
        index && ctx.nowMs - index.at <= TICKER_INDEX_MS
          ? index.rows
          : await waitRows(
              (loading ??= download(ctx, userAgent).finally(() => {
                loading = null
              })),
              ctx.signal
            )
      const want = company.ticker?.toUpperCase()
      const key = squash(stemOf(company.name))
      const row =
        (want ? rows.find((r) => r.ticker.toUpperCase() === want) : undefined) ??
        rows.find((r) => squash(stemOf(r.title)) === key)
      if (!row) return []
      const res = await ctx.http(`https://data.sec.gov/submissions/CIK${String(row.cik).padStart(10, '0')}.json`, {
        signal: ctx.signal,
        maxBytes: 4 * 1024 * 1024,
        userAgent
      })
      if (!res || res.status !== 200) return []
      return parseEdgarSubmissions(parseJson(res.text))
        .filter((f) => FORM_LABEL[f.form])
        .slice(0, 6)
        .map((f) =>
          item(this.def, 'filing', 'SEC EDGAR', {
            title: `${FORM_LABEL[f.form]}${f.description ? `: ${f.description}` : ''}`,
            snippet: '',
            url: f.link,
            date: f.date
          })
        )
    }
  }
}

const COMPANY_WORDS =
  /\b(company|corporation|manufacturer|retailer|bank|firm|conglomerate|group|multinational|business|provider|brand|startup|organi[sz]ation|enterprise|maker|developer|insurer|airline|operator|supplier|consultancy)\b/i

const wikipedia: IntelAdapter = {
  def: SOURCE('wikipedia'),
  hosts: () => ['en.wikipedia.org'],
  async run(company, ctx) {
    const stem = stemOf(company.name)
    const fetchSummary = async (pageTitle: string): Promise<{ item: IntelItem | null; canSearch: boolean }> => {
      const encoded = encodeURIComponent(pageTitle.replace(/ /g, '_'))
      const res = await ctx.http(`https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}?redirect=true`, {
        signal: ctx.signal
      })
      if (!res) return { item: null, canSearch: false }
      if (res.status === 404) return { item: null, canSearch: true }
      if (res.status !== 200) return { item: null, canSearch: false }
      const json = parseJson(res.text) as Record<string, unknown> | null
      const pageType = typeof json?.type === 'string' ? json.type : ''
      const s = parseWikipediaSummary(json)
      // A person, a place or a thing with the same name is not the company.
      if (!s || !COMPANY_WORDS.test(`${s.description} ${s.extract.slice(0, 200)}`)) {
        return { item: null, canSearch: pageType === 'standard' || pageType === 'disambiguation' }
      }
      return {
        item: item(this.def, 'profile', 'Wikipedia', {
          title: s.description ? `${s.title}: ${s.description}` : s.title,
          snippet: s.extract,
          url: s.link,
          date: ctx.today
        }),
        canSearch: false
      }
    }
    const direct = await fetchSummary(stem)
    if (direct.item) return [direct.item]
    if (!direct.canSearch) return []
    // Exact title was 404, a disambiguation page, or a non-company ("Apple" -> fruit, "Stripe" -> disambiguation).
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${stem} company`)}&srlimit=3&format=json`
    const searchRes = await ctx.http(searchUrl, { signal: ctx.signal })
    if (!searchRes || searchRes.status !== 200) return []
    const hits = (parseJson(searchRes.text) as { query?: { search?: unknown } } | null)?.query?.search
    if (!Array.isArray(hits)) return []
    for (const hit of hits.slice(0, 3)) {
      const candidate =
        typeof (hit as { title?: unknown } | null)?.title === 'string' ? (hit as { title: string }).title : ''
      if (!candidate || candidate.toLowerCase() === stem.toLowerCase() || !mentions(candidate, company)) continue
      const found = await fetchSummary(candidate)
      if (found.item) return [found.item]
    }
    return []
  }
}

const STRATEGIC_ROLE =
  /\b(vp|vice president|chief|cxo|cto|cio|cfo|ciso|head of|director|principal|staff|architect|ai|ml|machine learning|llm|data|cloud|security|platform|enterprise|sales|solutions)\b/i

function boardSlugs(company: CompanyRef): string[] {
  const out: string[] = []
  const push = (raw: string): void => {
    const clean = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '')
      .replace(/^-+|-+$/g, '')
    if (clean.length >= 2 && clean.length <= 40 && !out.includes(clean)) out.push(clean)
  }
  const stem = stemOf(company.name)
  push(squash(stem))
  push(stem.toLowerCase().replace(/[^a-z0-9]+/g, '-'))
  if (company.domain) {
    const label = company.domain.split('.')[0] ?? ''
    push(label)
    if (label.endsWith('hq') && label.length > 4) push(label.slice(0, -2))
  }
  return out.slice(0, 3)
}

function summarizeJobs(
  def: IntelSourceDef,
  boardName: string,
  boardUrl: string,
  total: number,
  jobs: readonly JobPosting[],
  today: string
): IntelItem[] {
  if (total === 0 || jobs.length === 0) return []
  const deptCounts = new Map<string, number>()
  for (const job of jobs) {
    const dept = job.department || 'General'
    deptCounts.set(dept, (deptCounts.get(dept) ?? 0) + 1)
  }
  const topDepts = [...deptCounts.entries()]
    .filter(([name]) => name !== 'General')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => `${name} (${count})`)
  const newestDate =
    jobs
      .map((j) => j.date)
      .filter((d): d is string => Boolean(d))
      .sort()
      .pop() ?? today
  const summaryTitle =
    topDepts.length > 0
      ? `Hiring ${total} open roles: top areas ${topDepts.join(', ')}`
      : `Hiring ${total} open roles on ${boardName}`
  const summarySnippet = jobs
    .slice(0, 5)
    .map((j) => (j.location ? `${j.title} (${j.location})` : j.title))
    .join('; ')
  const items: IntelItem[] = [
    item(def, 'hiring', boardName, {
      title: summaryTitle,
      snippet: summarySnippet,
      url: jobs[0]?.url ?? boardUrl,
      date: newestDate
    })
  ]
  const prioritized = [...jobs].sort((a, b) => {
    const sa = STRATEGIC_ROLE.test(a.title) ? 1 : 0
    const sb = STRATEGIC_ROLE.test(b.title) ? 1 : 0
    if (sb !== sa) return sb - sa
    return (b.date ?? '').localeCompare(a.date ?? '')
  })
  const seenTitles = new Set<string>()
  for (const job of prioritized) {
    if (items.length >= 4) break
    const key = squash(job.title)
    if (!key || seenTitles.has(key)) continue
    seenTitles.add(key)
    const loc = job.location ? ` (${job.location})` : ''
    items.push(
      item(def, 'hiring', boardName, {
        title: `Open role: ${job.title}${loc}`,
        snippet: job.department ? `Department: ${job.department}` : `Posted on ${boardName}`,
        url: job.url,
        date: job.date ?? newestDate
      })
    )
  }
  return items
}

/** Enterprise Greenhouse/Lever/Ashby boards with 600+ roles can exceed 512 KB; keep a strict 1.5 MB ceiling. */
const JOB_BOARD_MAX_BYTES = 1_500_000

const jobBoards: IntelAdapter = {
  def: SOURCE('job-boards'),
  hosts: () => ['boards-api.greenhouse.io', 'api.lever.co', 'api.ashbyhq.com'],
  async run(company, ctx) {
    const slugs = boardSlugs(company)
    if (slugs.length === 0) return []
    const probeSlug = async (slug: string) => {
      const boards = [
        {
          board: 'Greenhouse',
          boardUrl: `https://boards.greenhouse.io/${slug}`,
          url: `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
          parse: parseGreenhouseJobs
        },
        {
          board: 'Lever',
          boardUrl: `https://jobs.lever.co/${slug}`,
          url: `https://api.lever.co/v0/postings/${slug}?mode=json`,
          parse: parseLeverPostings
        },
        {
          board: 'Ashby',
          boardUrl: `https://jobs.ashbyhq.com/${slug}`,
          url: `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
          parse: parseAshbyJobs
        }
      ]
      const results = await Promise.all(
        boards.map(async (p) => {
          const res = await probe(ctx, p.url, REQUEST_MS, JOB_BOARD_MAX_BYTES)
          if (!res || res.status !== 200) return null
          const parsed = p.parse(parseJson(res.text))
          if (parsed.total === 0 || parsed.jobs.length === 0) return null
          return { board: p.board, boardUrl: p.boardUrl, ...parsed }
        })
      )
      return results.filter((r): r is NonNullable<typeof r> => r !== null).sort((a, b) => b.total - a.total)[0] ?? null
    }
    // Probe the primary slug first (3 requests) and only try secondary slugs when none matched, cutting ~67% of calls.
    const primary = await probeSlug(slugs[0] as string)
    if (primary) return summarizeJobs(this.def, primary.board, primary.boardUrl, primary.total, primary.jobs, ctx.today)
    if (slugs.length === 1) return []
    const fallbackResults = await Promise.all(slugs.slice(1).map((slug) => probeSlug(slug)))
    const best = fallbackResults
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => b.total - a.total)[0]
    if (!best) return []
    return summarizeJobs(this.def, best.board, best.boardUrl, best.total, best.jobs, ctx.today)
  }
}

/** The adapters that exist. A source in the catalogue without one is a slot. */
export function buildAdapters(): IntelAdapter[] {
  return [newsroom, jobBoards, edgar(), gdeltAdapter(), publisherFeeds, wikipedia]
}

/** Every fixed host a source can contact: the contract docs/NETWORK-EGRESS.md must list. A company's own domain is dynamic. */
export const STATIC_INTEL_HOSTS: readonly string[] = [
  ...new Set([
    ...buildAdapters().flatMap((a) =>
      a.hosts({ name: 'x', domain: null, country: null, ticker: null, confidence: 1 }, DEFAULT_PUBLISHERS)
    ),
    ...DEFAULT_PUBLISHERS.flatMap((p) => (p.feed ? [new URL(p.feed).hostname] : []))
  ])
]
