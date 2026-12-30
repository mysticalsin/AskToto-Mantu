/**
 * pipeline.ts: fetch, screen, rank and summarise company intel. It takes a `CompanyRef` and nothing else about a call:
 * no meeting title, address or transcript text can reach a request, because none is ever passed in. Nothing runs
 * unless the coach and that one source are both on. Sources run in parallel, each with its own time limit, and a source
 * that fails or is late is skipped, and one whose every request went unanswered counts as failed. The result is cached per company for six hours.
 */
import {
  CompanyRefSchema,
  INTEL_CACHE_MS,
  INTEL_FETCH_TIMEOUT_MS,
  INTEL_SUMMARISE_TIMEOUT_MS,
  INTEL_FILING_WINDOW_DAYS,
  INTEL_ITEMS_MAX,
  INTEL_MIN_CONFIDENCE,
  INTEL_NEWS_WINDOW_DAYS,
  INTEL_SNIPPET_MAX,
  INTEL_SOURCES,
  INTEL_TITLE_MAX,
  TIER_RANK,
  type CompanyRef,
  type IntelBrief,
  type IntelItem,
  type IntelSourceStatus
} from '@shared/live-coach/company-intel'
import { localDay } from '@shared/brain-decision-labels'
import { injectionLike } from '@shared/live-coach/sources'
import { hostAllowed } from '../../net/egress-policy'
import { sanitizeToolOutput } from '../custom-mcp'
import { buildAdapters, publishersFrom, validContact, type IntelAdapter } from './adapters'
import { bulletsFromReply, headlineBullets, type SummariseItem } from './compose'
import { createGuardedHttp, type FetchLike, type IntelHttp } from './http'
import { validCompanyName } from './resolve'

export interface IntelSettings {
  liveCoach: boolean
  /** By source id. A missing id is off. */
  companyIntelSources: Readonly<Record<string, boolean>>
  /** Extra https feed addresses the person trusts. */
  companyIntelFeeds: readonly string[]
}

export interface IntelPipelineDeps {
  settings(): IntelSettings
  /**
   * The contact address the SEC asks readers to give, from the admin policy only (the one value that leaves with a
   * request besides a company's name and domain; docs/NETWORK-EGRESS.md). Absent or empty: the SEC source stays quiet.
   */
  contact?(): string
  fetchFn: FetchLike
  now(): number
  /** The model call: the public items in, the raw reply out. Absent or failing means headlines. */
  summarise?(items: SummariseItem[]): Promise<string>
  /** The managed egress policy, when there is one. */
  egressAllowed?(host: string): boolean
  /** Test seam: each source's time limit. */
  timeoutMs?: number
  /** Test seam: how long the model call may hold the lookup. Past it, the cited headlines stand. */
  summariseTimeoutMs?: number
}

const DAY_MS = 24 * 60 * 60_000
const NEGATIVE_CACHE_MS = 10 * 60_000
const MODEL_ITEMS = 12
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
const keyOf = (c: CompanyRef): string => `${squash(c.name)}|${c.domain ?? ''}`

const clean = (raw: string): string => sanitizeToolOutput([raw]).text.replace(/\s+/g, ' ').trim()
const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 3).trimEnd()}...`)

/** The address without tracking noise, for telling one link from another. */
function linkKey(url: string): string {
  try {
    const u = new URL(url)
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_)/i.test(k)) u.searchParams.delete(k)
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}${u.search}`.toLowerCase()
  } catch {
    return url
  }
}

/** Cleaned, capped and screened items. One that reads like an instruction, or has no https link or no date, is dropped. */
export function screenItems(items: readonly IntelItem[]): IntelItem[] {
  const out: IntelItem[] = []
  for (const raw of items) {
    const title = cut(clean(raw.title), INTEL_TITLE_MAX)
    const snippet = cut(clean(raw.snippet), INTEL_SNIPPET_MAX)
    if (!title || injectionLike(title) || injectionLike(snippet) || injectionLike(`${title} ${snippet}`)) continue
    if (!/^https:\/\//i.test(raw.url) || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) continue
    out.push({ ...raw, title, snippet })
  }
  return out
}

const HIGH_SIGNAL_NEWS =
  /\b(fund(?:ed|ing)|raise[sd]?|series\s+[a-f]|invest(?:ment|ed|ing|or)|acquir(?:e[sd]?|ing)|acquisition|merger|ipo|earnings|revenue|layoff|hiring|expansion|partnership|launch(?:es|ed)?|contract)\b/i

const isAggregatorUrl = (url: string): number => {
  try {
    return new URL(url).hostname.toLowerCase() === 'news.google.com' ? 1 : 0
  } catch {
    return 0
  }
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function companyNamePattern(companyName: string): RegExp {
  const escaped = escapeRegex(companyName).replace(/\s+/g, '\\s+')
  const lead = /^\w/.test(companyName) ? '\\b' : '(?:^|[^\\w])'
  const trail = /\w$/.test(companyName) ? '\\b' : '(?:$|[^\\w])'
  return new RegExp(`${lead}${escaped}${trail}`, 'i')
}

/**
 * Headline-first relevance score for a single intel item:
 * 2 when the company appears directly in the headline,
 * 1 when it is an official Tier A source, a reference profile, or mentioned in the snippet (or when no company name is supplied),
 * 0 for incidental mentions.
 */
export function headlineRelevance(item: IntelItem, companyName?: string): 0 | 1 | 2 {
  const trimmed = companyName?.trim()
  if (!trimmed) return 1
  const pattern = companyNamePattern(trimmed)
  if (pattern.test(item.title)) return 2
  if (item.tier === 'A' || item.kind === 'profile' || pattern.test(item.snippet)) return 1
  return 0
}

/** Inside its window, deduplicated (the more credible source wins), most credible first, headline matches ahead of snippet-only mentions, high-signal events boosted, newest first within a tier. */
export function rankAndDedupe(items: readonly IntelItem[], nowMs: number, companyName?: string): IntelItem[] {
  const fresh = items.filter((i) => {
    if (i.kind === 'profile') return true
    const at = Date.parse(`${i.date}T00:00:00Z`)
    if (!Number.isFinite(at) || at > nowMs + DAY_MS) return false
    const window = i.kind === 'filing' ? INTEL_FILING_WINDOW_DAYS : INTEL_NEWS_WINDOW_DAYS
    return nowMs - at <= window * DAY_MS
  })
  const signalScore = (i: IntelItem): number =>
    i.kind === 'hiring' || i.kind === 'filing' || HIGH_SIGNAL_NEWS.test(`${i.title} ${i.snippet}`) ? 1 : 0
  const order = (a: IntelItem, b: IntelItem): number =>
    TIER_RANK[b.tier] - TIER_RANK[a.tier] ||
    headlineRelevance(b, companyName) - headlineRelevance(a, companyName) ||
    signalScore(b) - signalScore(a) ||
    b.date.localeCompare(a.date) ||
    isAggregatorUrl(a.url) - isAggregatorUrl(b.url)
  const kept: IntelItem[] = []
  const links = new Set<string>()
  const titles = new Set<string>()
  for (const i of [...fresh].sort(order)) {
    const l = linkKey(i.url)
    const t = squash(i.title)
    // A copy of a copy is still a copy: the keys of a dropped item count too.
    const dup = links.has(l) || (t !== '' && titles.has(t))
    links.add(l)
    if (t) titles.add(t)
    if (!dup) kept.push(i)
  }
  return kept
}

export function createIntelPipeline(deps: IntelPipelineDeps) {
  const adapters: IntelAdapter[] = buildAdapters()
  const timeoutMs = deps.timeoutMs ?? INTEL_FETCH_TIMEOUT_MS
  const summariseTimeoutMs = deps.summariseTimeoutMs ?? INTEL_SUMMARISE_TIMEOUT_MS
  const cache = new Map<
    string,
    { at: number; sources: string; brief: IntelBrief | null; failed: string[]; timedOut: boolean; unasked: boolean }
  >()
  const inFlight = new Map<string, Promise<IntelBrief | null>>()

  const enabled = (preview = false): IntelAdapter[] => {
    const s = deps.settings()
    return preview || s.liveCoach ? adapters.filter((a) => !a.def.slot && s.companyIntelSources[a.def.id] === true) : []
  }
  const setKey = (list: readonly IntelAdapter[]): string =>
    list
      .map((a) => a.def.id)
      .sort()
      .join(',')

  /** A company that may be looked up: well formed, a plain name, sure enough. Anything else is never sent. */
  function usable(company: CompanyRef): boolean {
    return (
      CompanyRefSchema.safeParse(company).success &&
      company.confidence >= INTEL_MIN_CONFIDENCE &&
      validCompanyName(company.name) &&
      (company.domain === null || DOMAIN.test(company.domain))
    )
  }

  async function runAdapter(
    a: IntelAdapter,
    company: CompanyRef,
    parentSignal?: AbortSignal,
    preview = false
  ): Promise<{ items: IntelItem[]; failed: boolean; timedOut: boolean; quiet?: boolean }> {
    const s = deps.settings()
    const publishers = publishersFrom(s.companyIntelFeeds)
    const hosts = a.hosts(company, publishers)
    const ac = new AbortController()
    const onParentAbort = (): void => ac.abort()
    parentSignal?.addEventListener('abort', onParentAbort, { once: true })
    if (parentSignal?.aborted) ac.abort()
    const guarded = createGuardedHttp({
      fetchFn: deps.fetchFn,
      allow: (h) => hostAllowed(h, hosts) && (deps.egressAllowed ? deps.egressAllowed(h) : true)
    })
    // Adapters turn a request with no answer into "no items". Only this count tells that apart from "nothing there".
    let asked = 0
    let answered = 0
    const http: IntelHttp = async (url, opts) => {
      asked += 1
      const res = await guarded(url, opts)
      if (res && res.status < 500 && res.status !== 429) answered += 1
      return res
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<{ items: IntelItem[]; failed: boolean; timedOut: boolean }>((resolve) => {
      timer = setTimeout(() => {
        ac.abort()
        resolve({ items: [], failed: true, timedOut: true })
      }, timeoutMs)
    })
    try {
      const work = a
        .run(company, {
          http,
          signal: ac.signal,
          today: localDay(new Date(deps.now())),
          nowMs: deps.now(),
          contact: deps.contact?.() ?? '',
          publishers,
          preview
        })
        .then(
          (items) => ({
            items,
            failed: items.length === 0 && asked > 0 && answered === 0,
            timedOut: false,
            // No request at all. The SEC source with its contact still answers: from the company index it holds.
            quiet: asked === 0 && !(a.def.id === 'sec-edgar' && validContact(deps.contact?.() ?? ''))
          }),
          () => ({ items: [] as IntelItem[], failed: true, timedOut: false })
        )
      return await Promise.race([work, late])
    } finally {
      if (timer) clearTimeout(timer)
      parentSignal?.removeEventListener('abort', onParentAbort)
      ac.abort()
    }
  }

  /** A command-line provider may ignore the abort signal, so this deadline does not depend on it. */
  function summariseWithin(items: SummariseItem[]): Promise<string> {
    const summarise = deps.summarise
    if (!summarise) return Promise.reject(new Error('no summarise'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('summarise timeout')), summariseTimeoutMs)
      summarise(items).then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error: unknown) => {
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error('summarise failed'))
        }
      )
    })
  }

  let forgetGen = 0
  const activeBatchControllers = new Set<AbortController>()

  async function build(
    company: CompanyRef,
    active: IntelAdapter[],
    preview = false
  ): Promise<{ brief: IntelBrief | null; failed: string[]; timedOut: boolean; unasked: boolean }> {
    // Soft-settle optimization: when timeoutMs is at production scale (>= 3s), Tier-A adapters
    // (job boards, newsroom, SEC) NEVER abort each other. Once all Tier-A adapters finish with at least
    // one real item, abort only slow Tier-B stragglers after the 2,800 ms soft window (leaving room for
    // the trusted-media RSS fallback when GDELT is slow or rate-limited).
    const forgetAc = new AbortController()
    const tierBAc = new AbortController()
    activeBatchControllers.add(forgetAc)
    activeBatchControllers.add(tierBAc)
    const onForget = (): void => tierBAc.abort()
    forgetAc.signal.addEventListener('abort', onForget, { once: true })
    const softBudgetMs = timeoutMs >= 3_000 ? 2_800 : null
    const tierACount = active.filter((a) => a.def.tier === 'A').length
    let tierADone = 0
    let tierAReady = false
    let softElapsed = false
    let softTimer: ReturnType<typeof setTimeout> | undefined
    const maybeAbortTierB = (): void => {
      if (softElapsed && tierAReady && tierADone >= tierACount) tierBAc.abort()
    }
    if (softBudgetMs !== null && tierACount > 0) {
      softTimer = setTimeout(() => {
        softElapsed = true
        maybeAbortTierB()
      }, softBudgetMs)
    }
    let runs: Array<{ a: IntelAdapter; items: IntelItem[]; failed: boolean; timedOut: boolean; quiet?: boolean }>
    try {
      runs = await Promise.all(
        active.map(async (a) => {
          const signal = a.def.tier === 'A' ? forgetAc.signal : tierBAc.signal
          const res = await runAdapter(a, company, signal, preview)
          if (a.def.tier === 'A') {
            tierADone += 1
            if (res.items.length > 0) tierAReady = true
            maybeAbortTierB()
          }
          return { a, ...res }
        })
      )
    } finally {
      if (softTimer) clearTimeout(softTimer)
      forgetAc.signal.removeEventListener('abort', onForget)
      activeBatchControllers.delete(forgetAc)
      activeBatchControllers.delete(tierBAc)
      tierBAc.abort()
    }
    const failed = runs.filter((r) => r.failed).map((r) => r.a.def.label)
    const timedOut = runs.some((r) => r.timedOut)
    const unasked = runs.every((r) => r.quiet === true)
    const gathered = runs.flatMap((r) => r.items)
    const ranked = rankAndDedupe(screenItems(gathered), deps.now(), company.name).slice(0, INTEL_ITEMS_MAX)
    if (ranked.length === 0) return { brief: null, failed, timedOut, unasked }
    const top = ranked.slice(0, MODEL_ITEMS)
    let bullets = headlineBullets(top)
    if (deps.summarise) {
      const shown: SummariseItem[] = top.map((i) => ({
        sourceName: i.sourceName,
        title: i.title,
        snippet: i.snippet,
        date: i.date,
        url: i.url
      }))
      try {
        const reply = await summariseWithin(shown)
        const composed = bulletsFromReply(reply, top)
        if (composed.length > 0) bullets = composed
      } catch {
        // The headlines stand: no model, no summary, or the model did not answer in time.
      }
    }
    return {
      brief: bullets.length > 0 ? { company: company.name, generatedAtMs: deps.now(), bullets } : null,
      failed,
      timedOut,
      unasked
    }
  }

  return {
    /** Every source with its tier and whether the person switched it on. */
    sources(): IntelSourceStatus[] {
      const s = deps.settings()
      return INTEL_SOURCES.map((d) => ({
        id: d.id,
        label: d.label,
        tier: d.tier,
        blurb: d.blurb,
        slot: d.slot,
        needsKey: d.needsKey,
        allowed: s.companyIntelSources[d.id] === true
      }))
    },

    /** What a fresh lookup already holds, with no call. Null when nothing is held, it is old, or the switches changed. */
    cached(company: CompanyRef): IntelBrief | null {
      const hit = cache.get(keyOf(company))
      const active = enabled()
      if (!hit || active.length === 0 || hit.sources !== setKey(active) || deps.now() - hit.at >= INTEL_CACHE_MS)
        return null
      return hit.brief
    },

    /** The brief for a company from the sources that are on. Null when none is on, the company is unsure, or nothing came. */
    async lookup(company: CompanyRef, opts?: { preview?: boolean }): Promise<IntelBrief | null> {
      const active = enabled(opts?.preview === true)
      if (active.length === 0 || !usable(company)) return null
      const key = keyOf(company)
      const sources = setKey(active)
      const hit = cache.get(key)
      // A person who presses again after "could not reach" gets a new try, not the same answer from memory.
      const retry = opts?.preview === true && hit?.brief === null && hit.failed.length > 0
      if (
        hit &&
        !retry &&
        hit.sources === sources &&
        deps.now() - hit.at < (hit.brief ? INTEL_CACHE_MS : NEGATIVE_CACHE_MS)
      )
        return hit.brief
      const running = inFlight.get(`${key}|${sources}`)
      if (running) return running
      const gen = forgetGen
      const job = build(company, active, opts?.preview === true)
        .then(({ brief, failed, timedOut, unasked }) => {
          if (gen === forgetGen) {
            if (cache.size >= 50) cache.clear()
            cache.set(key, { at: deps.now(), sources, brief, failed, timedOut, unasked })
          }
          return brief
        })
        .catch(() => null)
        .finally(() => inFlight.delete(`${key}|${sources}`))
      inFlight.set(`${key}|${sources}`, job)
      return job
    },

    /** The sources (by label) that failed or ran late in the last lookup for this company. Empty when none did. */
    failed(company: CompanyRef): string[] {
      return cache.get(keyOf(company))?.failed ?? []
    },

    /** True when the last lookup for this company could make no request, so "nothing found" would not be true. */
    unasked(company: CompanyRef): boolean {
      return cache.get(keyOf(company))?.unasked === true
    },

    /** True when the last lookup for this company had a source that ran out of time. */
    timedOut(company: CompanyRef): boolean {
      return cache.get(keyOf(company))?.timedOut === true
    },

    /** True when the SEC source is on but has no admin-set contact, so it stays quiet. */
    needsContact(opts?: { preview?: boolean }): boolean {
      return (
        enabled(opts?.preview === true).some((a) => a.def.id === 'sec-edgar') && !validContact(deps.contact?.() ?? '')
      )
    },

    forget(): void {
      forgetGen += 1
      cache.clear()
      for (const ac of activeBatchControllers) ac.abort()
      activeBatchControllers.clear()
    }
  }
}

export type IntelPipeline = ReturnType<typeof createIntelPipeline>
