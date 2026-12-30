import { z } from 'zod'
import { cueLine } from './copy'
import type { CoachCue } from './types'

/**
 * Company intel: what the coach may know about the company on the other side of a call, from sources a person can
 * trust, with the source and the date shown on every line. Everything here is shared by main and the page: the source
 * catalogue, the shapes and the one cue a bullet makes. Every source is off until the person switches it on.
 */

export const COMPANY_INTEL_IPC = {
  sources: 'company-intel:sources',
  test: 'company-intel:test',
  brief: 'company-intel:brief',
  cues: 'company-intel:cues'
} as const

/** Before a call each source has this long. */
export const INTEL_FETCH_TIMEOUT_MS = 6000
/** The model call cannot hold a lookup longer than this. Past it, the cited headlines stand. */
export const INTEL_SUMMARISE_TIMEOUT_MS = 10_000
export const INTEL_CACHE_MS = 6 * 60 * 60_000
export const INTEL_NEWS_WINDOW_DAYS = 90
export const INTEL_FILING_WINDOW_DAYS = 365
/** The least confidence a company needs before any lookup is made. Below it nothing leaves the device. */
export const INTEL_MIN_CONFIDENCE = 0.7
export const INTEL_ITEMS_MAX = 24
export const INTEL_BULLETS_MAX = 6
export const INTEL_BODY_MAX_BYTES = 512 * 1024
export const INTEL_TITLE_MAX = 140
export const INTEL_SNIPPET_MAX = 240
export const INTEL_BULLET_MAX = 110
export const INTEL_TIP_MAX = 60
/** At most one company-intel cue in this time, and one held at a time. */
export const INTEL_CUE_GAP_MS = 2 * 60_000

/** A: the company or a regulator itself. B: a reputable news publisher. C: an encyclopedia. */
export const INTEL_TIERS = ['A', 'B', 'C'] as const
export type IntelTier = (typeof INTEL_TIERS)[number]
export const TIER_LABEL: Record<IntelTier, string> = { A: 'Official', B: 'Reputable news', C: 'Reference' }
export const TIER_RANK: Record<IntelTier, number> = { A: 3, B: 2, C: 1 }

export interface IntelSourceDef {
  id: string
  label: string
  tier: IntelTier
  /** A slot has no adapter yet: a company with a key sets it up later. It is listed, and it never makes a call. */
  slot: boolean
  needsKey: boolean
  blurb: string
}

/** Every source the person can switch on, in the order they are listed. */
export const INTEL_SOURCES: readonly IntelSourceDef[] = [
  {
    id: 'company-newsroom',
    label: 'Company newsroom',
    tier: 'A',
    slot: false,
    needsKey: false,
    blurb: "The company's own press page and feed, read from its website."
  },
  {
    id: 'job-boards',
    label: 'Job boards & hiring',
    tier: 'A',
    slot: false,
    needsKey: false,
    blurb: 'Public open roles and hiring priorities from Greenhouse, Lever and Ashby career boards.'
  },
  {
    id: 'sec-edgar',
    label: 'SEC filings (EDGAR)',
    tier: 'A',
    slot: false,
    needsKey: false,
    blurb:
      'Recent filings of US-listed companies, from the SEC. The SEC asks for a contact address, which your company sets; until then this source stays quiet.'
  },
  {
    id: 'companies-house',
    label: 'UK Companies House',
    tier: 'A',
    slot: true,
    needsKey: true,
    blurb: 'Your company can connect this.'
  },
  {
    id: 'exchange-announcements',
    label: 'Stock exchange announcements',
    tier: 'A',
    slot: true,
    needsKey: false,
    blurb: 'Your company can connect this.'
  },
  {
    id: 'gdelt-news',
    label: 'News mentions (GDELT)',
    tier: 'B',
    slot: false,
    needsKey: false,
    blurb:
      'News, funding, M&A and expansion headlines from major media outlets (BBC, Forbes, Reuters, Bloomberg, FT, WSJ, CNBC, TechCrunch and more). Links only, nothing behind a paywall.'
  },
  {
    id: 'publisher-feeds',
    label: 'Publisher feeds',
    tier: 'B',
    slot: false,
    needsKey: false,
    blurb:
      'Public business RSS feeds from BBC, Forbes, FT, Bloomberg, WSJ, CNBC, The Guardian, TechCrunch and Les Echos.'
  },
  {
    id: 'wikipedia',
    label: 'Wikipedia profile',
    tier: 'C',
    slot: false,
    needsKey: false,
    blurb: 'A short profile: what the company is and does.'
  },
  {
    id: 'crunchbase',
    label: 'Crunchbase',
    tier: 'B',
    slot: true,
    needsKey: true,
    blurb: 'Your company can connect this.'
  },
  {
    id: 'pitchbook',
    label: 'PitchBook',
    tier: 'B',
    slot: true,
    needsKey: true,
    blurb: 'Your company can connect this.'
  }
]

/** The publishers the news sources trust. A headline from any other site is dropped. `feed` is its public feed, if it has one. */
export interface Publisher {
  name: string
  domains: readonly string[]
  feed: string | null
}

export const DEFAULT_PUBLISHERS: readonly Publisher[] = [
  { name: 'Reuters', domains: ['reuters.com'], feed: null },
  { name: 'AP', domains: ['apnews.com'], feed: null },
  { name: 'Financial Times', domains: ['ft.com'], feed: 'https://www.ft.com/rss/home' },
  { name: 'Bloomberg', domains: ['bloomberg.com'], feed: 'https://feeds.bloomberg.com/markets/news.rss' },
  {
    name: 'Wall Street Journal',
    domains: ['wsj.com'],
    feed: 'https://feeds.content.dowjones.io/public/rss/RSSMarketsMain'
  },
  { name: 'Les Echos', domains: ['lesechos.fr'], feed: 'https://www.lesechos.fr/rss/rss_une.xml' },
  { name: 'BBC', domains: ['bbc.com', 'bbc.co.uk'], feed: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  { name: 'Forbes', domains: ['forbes.com'], feed: 'https://www.forbes.com/business/feed/' },
  {
    name: 'CNBC',
    domains: ['cnbc.com'],
    feed: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10001147'
  },
  { name: 'The Guardian', domains: ['theguardian.com'], feed: 'https://www.theguardian.com/uk/business/rss' },
  { name: 'TechCrunch', domains: ['techcrunch.com'], feed: 'https://techcrunch.com/feed/' },
  { name: 'The Economist', domains: ['economist.com'], feed: null },
  { name: 'Fortune', domains: ['fortune.com'], feed: null },
  { name: 'Axios', domains: ['axios.com'], feed: null },
  { name: 'Harvard Business Review', domains: ['hbr.org'], feed: null },
  { name: 'Le Figaro', domains: ['lefigaro.fr'], feed: null },
  { name: 'MarketWatch', domains: ['marketwatch.com'], feed: null },
  { name: 'Business Wire', domains: ['businesswire.com'], feed: null },
  { name: 'PR Newswire', domains: ['prnewswire.com'], feed: null }
]

/** Who the coach thinks is on the other side. Only these four fields may ever leave the device. */
export const CompanyRefSchema = z
  .object({
    name: z.string().min(2).max(80),
    domain: z.string().max(120).nullable(),
    country: z.string().length(2).nullable(),
    ticker: z.string().min(1).max(10).nullable(),
    confidence: z.number().min(0).max(1)
  })
  .strict()
export type CompanyRef = z.infer<typeof CompanyRefSchema>

export type IntelKind = 'news' | 'press' | 'filing' | 'hiring' | 'profile'

/** One thing a source said, with where and when. A claim is never made without one of these behind it. */
export interface IntelItem {
  sourceId: string
  sourceName: string
  tier: IntelTier
  kind: IntelKind
  title: string
  snippet: string
  url: string
  /** `YYYY-MM-DD`. A profile carries the day it was read. */
  date: string
}

export const IntelBulletSchema = z
  .object({
    text: z.string().min(1).max(INTEL_BULLET_MAX),
    tip: z.string().max(INTEL_TIP_MAX),
    sourceId: z.string().min(1).max(64),
    sourceName: z.string().min(1).max(60),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    url: z.string().url().max(500)
  })
  .strict()
export type IntelBullet = z.infer<typeof IntelBulletSchema>

export const PrepMemoryItemSchema = z
  .object({
    title: z.string().min(1).max(160),
    date: z.string().max(40).optional(),
    summary: z.string().min(1).max(320),
    // 'research' is looked up (Dust agent thread, Monid): shown, never spoken of as a past conversation.
    source: z.enum(['meeting', 'second-brain', 'research'])
  })
  .strict()
export type PrepMemoryItem = z.infer<typeof PrepMemoryItemSchema>

export const PrepDossierSchema = z
  .object({
    /** Bullet-point recap of verified recent news with source citations. */
    newsRecap: z.array(z.string().min(1).max(240)).max(10),
    /** Relevant past meetings, conversations, contacts, and open follow-ups from Second Brain. */
    memoryContext: z.array(PrepMemoryItemSchema).max(10),
    /** Concrete ways we can work with them, grounded in news and past history. */
    howToWorkWithThem: z.array(z.string().min(1).max(260)).max(6),
    /** Tactical call game plan: opening hook, discovery angles, watch-outs, concrete next step. */
    callGamePlan: z.array(z.string().min(1).max(260)).max(6)
  })
  .strict()
export type PrepDossier = z.infer<typeof PrepDossierSchema>

export const IntelBriefSchema = z
  .object({
    company: z.string().min(1).max(80),
    generatedAtMs: z.number().int().nonnegative(),
    bullets: z.array(IntelBulletSchema).max(INTEL_BULLETS_MAX),
    dossier: PrepDossierSchema.optional(),
    /** No news source was on, or none could be asked, so local notes are all there is. Absent: news was searched. */
    news: z.enum(['off', 'unasked']).optional(),
    /** The sources (by label) that could not be reached, when the brief has no headline. */
    unreached: z.array(z.string().max(60)).max(10).optional()
  })
  .strict()
export type IntelBrief = z.infer<typeof IntelBriefSchema>

export interface IntelSourceStatus {
  id: string
  label: string
  tier: IntelTier
  blurb: string
  slot: boolean
  needsKey: boolean
  allowed: boolean
}

export const IntelSourceStatusSchema = z
  .object({
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(60),
    tier: z.enum(INTEL_TIERS),
    blurb: z.string().max(200),
    slot: z.boolean(),
    needsKey: z.boolean(),
    allowed: z.boolean()
  })
  .strict()
export const IntelSourcesReplySchema = z.object({ sources: z.array(IntelSourceStatusSchema).max(20) }).strict()

/** QA: type a company name, see its brief. The name is the only thing sent. */
export const IntelTestRequestSchema = z.object({ company: z.string().trim().min(2).max(80) }).strict()
export const IntelTestReplySchema = z
  .object({
    kind: z.enum(['ready', 'empty', 'off', 'unclear']),
    brief: IntelBriefSchema.nullable(),
    /** The labels of the sources that failed or ran late, when there was nothing to show. */
    failed: z.array(z.string().max(60)).max(10).optional(),
    /** Sources are on, but none of them could make a request for this company. */
    unasked: z.boolean().optional(),
    /** True when a source ran out of time and nothing was left to show. */
    timedOut: z.boolean().optional(),
    /** The SEC source is on but stays quiet until the organisation's admin policy gives it a contact address. */
    needsContact: z.boolean().optional()
  })
  .strict()
export type IntelTestReply = z.infer<typeof IntelTestReplySchema>

/** In a call: the company names the page heard, as names only. Never a transcript line. */
export const IntelCuesRequestSchema = z
  .object({
    meetingStartedAt: z.number().int().positive(),
    mentions: z.array(z.string().min(2).max(80)).max(5)
  })
  .strict()
export const IntelCuesReplySchema = z.object({ brief: IntelBriefSchema.nullable() }).strict()

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-11-12` as `12 Nov`. */
export function shortDate(iso: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso)
  const month = m ? SHORT_MONTHS[Number(m[1]) - 1] : undefined
  return m && month ? `${Number(m[2])} ${month}` : iso
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The citation printed with a bullet: `Reuters, 12 Nov`. */
export const citationOf = (b: Pick<IntelBullet, 'sourceName' | 'date'>): string =>
  `${b.sourceName}, ${shortDate(b.date)}`

/** A bullet as a context cue: the fact, then who said it and when, then the tip. The fact is data, cut to one line. */
export function intelCue(bullet: IntelBullet, nowMs: number): CoachCue {
  const key = `intel:${bullet.sourceId}:${oneLine(bullet.text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)}`
  const cite = citationOf(bullet)
  const why = `${cite}${bullet.tip ? `: ${bullet.tip}` : ''}`
  return {
    id: key,
    type: 'context',
    key,
    citation: cite.slice(0, 56),
    ...cueLine('context', { say: bullet.text, why }),
    createdAtMs: nowMs,
    evidenceT: null,
    priority: 12
  }
}

const SUFFIX = 'Inc|Corp|Corporation|Ltd|Limited|LLC|GmbH|SAS|SA|PLC|AG|NV|BV|Group|Holdings|Technologies|Systems'
const MENTION = new RegExp(`\\b([A-Z][\\w&'-]+(?:\\s+[A-Z][\\w&'-]+){0,3})\\s+(?:${SUFFIX})\\b`, 'g')

const MENTION_WHOLE = new RegExp(`^[A-Z][\\w&'-]+(?:\\s+[A-Z][\\w&'-]+){0,3}\\s+(?:${SUFFIX})$`)

/** True for exactly what `extractCompanyMentions` returns: main re-checks a name from the page with this. */
export const isCompanyMention = (name: string): boolean =>
  name.length >= 2 && name.length <= 80 && MENTION_WHOLE.test(name)

/**
 * Company names a transcript line mentions, by the legal ending they carry ("Acme Corp"). Names only: the line itself
 * is never kept. A weak hint on its own; the resolver treats it as one.
 */
export function extractCompanyMentions(lines: readonly { text: string }[], max = 5): string[] {
  const found = new Set<string>()
  for (const line of lines) {
    for (const m of line.text.matchAll(MENTION)) {
      const name = oneLine(m[0])
      if (name.length >= 2 && name.length <= 80) found.add(name)
      if (found.size >= max) return [...found]
    }
  }
  return [...found]
}
