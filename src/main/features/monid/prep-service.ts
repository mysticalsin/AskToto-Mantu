import {
  MONID_CACHE_TTL_MS,
  MONID_MAX_ATTENDEES_PER_MEETING,
  MonidCompanySnapshotSchema,
  MonidMeetingPrepResultSchema,
  MonidPersonSnapshotSchema,
  type MonidAttendeeQuery,
  type MonidCompanyPost,
  type MonidCompanySnapshot,
  type MonidMeetingPrepRequest,
  type MonidMeetingPrepResult,
  type MonidPastRole,
  type MonidPersonSnapshot
} from '@shared/monid-prep'
import { sanitizeToolOutput } from '../custom-mcp'
import type { MonidClient } from './client'

export interface MonidPrepServiceDeps {
  client: MonidClient
  now?: () => number
  cacheTtlMs?: number
}

interface CacheEntry<T> {
  at: number
  value: T
}

const PUBLIC_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com'
])

function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null
  const stripped = sanitizeToolOutput([raw]).text.replace(/\s+/g, ' ').trim()
  if (!stripped) return null
  return stripped.length <= max ? stripped : `${stripped.slice(0, Math.max(1, max - 3)).trimEnd()}...`
}

function cleanInt(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.trunc(raw)
  return null
}

function safeHttpsUrl(raw: unknown, max = 300): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`)
    if (u.protocol !== 'https:') return null
    return u.href.slice(0, max)
  } catch {
    return null
  }
}

function isLinkedinHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === 'linkedin.com' || h.endsWith('.linkedin.com')
}

function normalizeLinkedinPersonUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim()
  if (!v) return null
  if (/^https?:\/\//i.test(v)) {
    const safe = safeHttpsUrl(v)
    if (!safe) return null
    try {
      const u = new URL(safe)
      if (!isLinkedinHost(u.hostname)) return null
      const match = /^\/in\/([a-zA-Z0-9._-]{2,120})(?:\/.*)?$/i.exec(u.pathname)
      return match ? `https://www.linkedin.com/in/${match[1]}` : null
    } catch {
      return null
    }
  }
  const slug = v.replace(/^@/, '').replace(/^in\//i, '').replace(/\/+$/, '')
  if (!/^[a-zA-Z0-9._-]{2,120}$/.test(slug)) return null
  return `https://www.linkedin.com/in/${slug}`
}

function normalizeLinkedinCompanyUrl(raw: unknown, fallbackSlug: string): string {
  const safe = safeHttpsUrl(raw)
  if (safe) {
    try {
      const u = new URL(safe)
      if (isLinkedinHost(u.hostname) && /^\/company\/[a-zA-Z0-9._-]+/i.test(u.pathname)) {
        return `${u.origin}${u.pathname}`.slice(0, 300)
      }
    } catch {
      // fall through to canonical slug URL
    }
  }
  return `https://www.linkedin.com/company/${fallbackSlug}`
}

function isHardMonidError(res: { status?: number; error?: string }): boolean {
  if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) return true
  return /egress|not configured|blocked/i.test(res.error ?? '')
}

function normalizeCompanySlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim().toLowerCase()
  if (!v) return null
  const m = /linkedin\.com\/company\/([a-z0-9][a-z0-9-]{0,99})/i.exec(v)
  if (m) return m[1].toLowerCase()
  const stripped = v.replace(/^company\//, '').replace(/\/+$/, '')
  return /^[a-z0-9][a-z0-9-]{0,99}$/.test(stripped) ? stripped : null
}

function domainOfEmail(email?: string): string | null {
  if (!email) return null
  const idx = email.lastIndexOf('@')
  if (idx < 1) return null
  const d = email
    .slice(idx + 1)
    .trim()
    .toLowerCase()
  return d && d.includes('.') && !PUBLIC_DOMAINS.has(d) ? d : null
}

const MULTI_PART_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'])

function slugFromDomainOrName(domain?: string | null, company?: string | null): string | null {
  if (domain && !PUBLIC_DOMAINS.has(domain.toLowerCase())) {
    const parts = domain.toLowerCase().split('.').filter(Boolean)
    const core =
      parts.length >= 3 && parts[parts.length - 1].length === 2 && MULTI_PART_SECOND_LEVEL.has(parts[parts.length - 2])
        ? parts[parts.length - 3]
        : parts.length >= 2
          ? parts[parts.length - 2]
          : parts[0]
    if (core && /^[a-z0-9][a-z0-9-]{1,60}$/.test(core)) return core
  }
  if (company) {
    const lowerComp = company.trim().toLowerCase()
    if (PUBLIC_DOMAINS.has(`${lowerComp}.com`) || lowerComp === 'external contact') return null
    const s = lowerComp.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (s.length >= 2 && s.length <= 60) return s
  }
  return null
}

function parseHunterCombined(raw: unknown): {
  personName: string | null
  title: string | null
  seniority: string | null
  department: string | null
  location: string | null
  linkedinUrl: string | null
  company: MonidCompanySnapshot | null
} {
  const data = (raw as { data?: { person?: Record<string, unknown>; company?: Record<string, unknown> } } | null)?.data
  const p = data?.person
  const c = data?.company
  const emp = (p?.employment ?? null) as Record<string, unknown> | null
  const pNameObj = (p?.name ?? null) as { fullName?: unknown } | null
  const pLi = (p?.linkedin ?? null) as { handle?: unknown } | null
  const cLi = (c?.linkedin ?? null) as { handle?: unknown } | null
  const cMetrics = (c?.metrics ?? null) as Record<string, unknown> | null
  const cCat = (c?.category ?? null) as Record<string, unknown> | null

  let company: MonidCompanySnapshot | null = null
  const companyName = cleanText(c?.name ?? c?.legalName ?? emp?.name, 120)
  if (companyName) {
    const slug = normalizeCompanySlug(cLi?.handle)
    const rawTech = Array.isArray(c?.tech) ? c.tech : []
    const techStack = rawTech
      .map((t) => cleanText(t, 60))
      .filter((t): t is string => t !== null)
      .slice(0, 15)
    const rawTags = Array.isArray(c?.tags) ? c.tags : []
    const specialties = rawTags
      .map((t) => cleanText(t, 80))
      .filter((t): t is string => t !== null)
      .slice(0, 10)
    company = MonidCompanySnapshotSchema.parse({
      name: companyName,
      domain: cleanText(c?.domain ?? emp?.domain, 120),
      industry: cleanText(cCat?.industry ?? cCat?.sector ?? cCat?.industryGroup, 120),
      tagline: null,
      description: cleanText(c?.description, 400),
      headquarters: cleanText(c?.location, 140),
      employeeCount: cleanInt(cMetrics?.employeesCount),
      companySize: cleanText(cMetrics?.employees, 60),
      followers: null,
      ticker: cleanText(c?.ticker, 20),
      linkedinSlug: slug,
      linkedinUrl: slug ? `https://www.linkedin.com/company/${slug}` : null,
      techStack,
      specialties,
      recentPosts: [],
      sources: ['hunterio/combined/find'],
      cached: false
    })
  }

  return {
    personName: cleanText(pNameObj?.fullName, 120),
    title: cleanText(emp?.title, 140),
    seniority: cleanText(emp?.seniority, 80),
    department: cleanText(emp?.role ?? emp?.subRole, 80),
    location: cleanText(p?.location, 140),
    linkedinUrl: normalizeLinkedinPersonUrl(pLi?.handle),
    company
  }
}

function parsePloidProfile(raw: unknown, fallbackName: string): MonidPersonSnapshot | null {
  const d = (raw as { data?: Record<string, unknown> } | null)?.data ?? (raw as Record<string, unknown> | null)
  if (!d || typeof d !== 'object') return null
  const name = cleanText(d.fullName, 120) ?? cleanText(`${d.firstName ?? ''} ${d.lastName ?? ''}`, 120) ?? fallbackName
  if (!name) return null
  const cur = (d.currentPosition ?? null) as Record<string, unknown> | null
  const rawPositions = Array.isArray(d.positions) ? (d.positions as Record<string, unknown>[]) : []
  const pastRoles: MonidPastRole[] = []
  for (const pos of rawPositions) {
    if (pos.current === true) continue
    const title = cleanText(pos.title, 120)
    const company = cleanText(pos.companyName, 120)
    if (!title || !company) continue
    const start = cleanText(pos.startsAt, 24)
    const end = cleanText(pos.endsAt, 24)
    const period = start && end ? `${start} to ${end}` : (start ?? end ?? undefined)
    pastRoles.push({ title, company, ...(period ? { period } : {}) })
    if (pastRoles.length >= 4) break
  }
  const rawEdu = Array.isArray(d.education) ? (d.education as Record<string, unknown>[]) : []
  const education: string[] = []
  for (const e of rawEdu) {
    const school = cleanText(e.school ?? e.schoolName, 100)
    const degree = cleanText(e.degree ?? e.degreeName, 60)
    const line = school && degree ? `${school} (${degree})` : school
    if (line) education.push(line.slice(0, 140))
    if (education.length >= 2) break
  }
  return MonidPersonSnapshotSchema.parse({
    name,
    headline: cleanText(d.headline, 240),
    title: cleanText(cur?.title, 140),
    company: cleanText(cur?.companyName, 120),
    seniority: cleanText(cur?.seniority, 80),
    department: cleanText(cur?.department, 80),
    location: cleanText(d.location, 140),
    summary: cleanText(d.summary, 500),
    linkedinUrl: normalizeLinkedinPersonUrl(d.profileUrl ?? d.publicIdentifier),
    followerCount: cleanInt(d.followerCount),
    tenureStart: cleanText(cur?.startsAt, 40),
    pastRoles,
    education,
    recentPosts: [],
    sources: ['ploid/linkedin/profile'],
    cached: false
  })
}

function parsePloidSearchFirstUrl(raw: unknown): string | null {
  const obj = raw as { data?: { items?: unknown[]; results?: unknown[] }; items?: unknown[] } | null
  const list = obj?.data?.items ?? obj?.data?.results ?? obj?.items ?? []
  if (!Array.isArray(list) || list.length === 0) return null
  const first = list[0] as Record<string, unknown> | null
  if (!first || typeof first !== 'object') return null
  return normalizeLinkedinPersonUrl(first.profileUrl ?? first.url ?? first.publicIdentifier ?? first.linkedinUrl)
}

function parsePloidPosts(raw: unknown): string[] {
  const obj = raw as { data?: { items?: unknown[] }; items?: unknown[] } | null
  const list = obj?.data?.items ?? obj?.items ?? []
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const text = cleanText(rec.text ?? rec.commentary ?? rec.title, 240)
    if (text) out.push(text)
    if (out.length >= 3) break
  }
  return out
}

function parseLitescrapeCompany(raw: unknown, fallbackName: string, slug: string): MonidCompanySnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const name = cleanText(d.name, 120) ?? fallbackName
  if (!name) return null
  const rawSpec = Array.isArray(d.specialties)
    ? d.specialties
    : typeof d.specialties === 'string'
      ? d.specialties.split(',')
      : []
  const specialties = rawSpec
    .map((s) => cleanText(s, 80))
    .filter((s): s is string => s !== null)
    .slice(0, 10)
  return MonidCompanySnapshotSchema.parse({
    name,
    domain: cleanText(d.website, 120),
    industry: cleanText(d.industry, 120),
    tagline: cleanText(d.tagline, 240),
    description: cleanText(d.description, 400),
    headquarters: cleanText(d.headquarters, 140),
    employeeCount: cleanInt(d.employee_count),
    companySize: cleanText(d.company_size, 60),
    followers: cleanInt(d.followers),
    ticker: null,
    linkedinSlug: slug,
    linkedinUrl: normalizeLinkedinCompanyUrl(d.url, slug),
    techStack: [],
    specialties,
    recentPosts: [],
    sources: ['litescrape/linkedin/company'],
    cached: false
  })
}

function parseLitescrapePosts(raw: unknown): MonidCompanyPost[] {
  const obj = raw as { posts?: unknown[] } | null
  if (!Array.isArray(obj?.posts)) return []
  const out: MonidCompanyPost[] = []
  for (const post of obj.posts) {
    if (!post || typeof post !== 'object') continue
    const rec = post as Record<string, unknown>
    const text = cleanText(rec.text, 240)
    if (!text) continue
    out.push({
      text,
      url: safeHttpsUrl(rec.url, 400),
      publishedAt: cleanText(rec.published_at, 40),
      reactions: cleanInt(rec.reactions)
    })
    if (out.length >= 3) break
  }
  return out
}

function mergeCompanies(
  base: MonidCompanySnapshot | null,
  extra: MonidCompanySnapshot | null
): MonidCompanySnapshot | null {
  if (!base) return extra
  if (!extra) return base
  const sources = [...new Set([...base.sources, ...extra.sources])].slice(0, 6)
  const specialties = [...new Set([...extra.specialties, ...base.specialties])].slice(0, 10)
  const techStack = [...new Set([...base.techStack, ...extra.techStack])].slice(0, 15)
  const recentPosts = extra.recentPosts.length > 0 ? extra.recentPosts : base.recentPosts
  return MonidCompanySnapshotSchema.parse({
    name: extra.name || base.name,
    domain: base.domain ?? extra.domain,
    industry: extra.industry ?? base.industry,
    tagline: extra.tagline ?? base.tagline,
    description: extra.description ?? base.description,
    headquarters: extra.headquarters ?? base.headquarters,
    employeeCount: extra.employeeCount ?? base.employeeCount,
    companySize: extra.companySize ?? base.companySize,
    followers: extra.followers ?? base.followers,
    ticker: base.ticker ?? extra.ticker,
    linkedinSlug: extra.linkedinSlug ?? base.linkedinSlug,
    linkedinUrl: extra.linkedinUrl ?? base.linkedinUrl,
    techStack,
    specialties,
    recentPosts,
    sources,
    cached: base.cached && extra.cached
  })
}

/**
 * Cascading 360 meeting prep enrichment backed by Monid.ai.
 * Caches people and companies for 24h in memory so repeated meetings cost $0.
 */
export function createMonidPrepService(deps: MonidPrepServiceDeps) {
  const now = deps.now ?? Date.now
  const ttlMs = deps.cacheTtlMs ?? MONID_CACHE_TTL_MS
  const personCache = new Map<string, CacheEntry<MonidPersonSnapshot>>()
  const companyCache = new Map<string, CacheEntry<MonidCompanySnapshot>>()

  function readCache<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
    const hit = map.get(key)
    if (!hit) return null
    if (now() - hit.at > ttlMs) {
      map.delete(key)
      return null
    }
    return hit.value
  }

  function writeCache<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
    if (map.size > 200) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
    map.set(key, { at: now(), value })
  }

  let generation = 0

  function reset(): void {
    generation += 1
    personCache.clear()
    companyCache.clear()
  }

  function companyCacheKeys(values: ReadonlyArray<string | null | undefined>): string[] {
    const out = new Set<string>()
    for (const raw of values) {
      const key = (raw ?? '').trim().toLowerCase()
      if (key) out.add(key)
    }
    return [...out]
  }

  async function enrichCompany(
    input: {
      name?: string | null
      domain?: string | null
      linkedinSlug?: string | null
      seed?: MonidCompanySnapshot | null
    },
    signal?: AbortSignal
  ): Promise<{ company: MonidCompanySnapshot | null; costUsd: number; error?: string }> {
    const gen = generation
    const slug = normalizeCompanySlug(input.linkedinSlug) ?? slugFromDomainOrName(input.domain, input.name)
    const lookupKeys = companyCacheKeys([slug, input.domain, input.name])
    if (lookupKeys.length === 0) return { company: input.seed ?? null, costUsd: 0 }

    for (const key of lookupKeys) {
      const cached = readCache(companyCache, key)
      if (cached) {
        const mergedCached = mergeCompanies(input.seed ?? null, { ...cached, cached: true })
        if (mergedCached && input.seed && gen === generation) {
          writeCache(companyCache, key, mergedCached)
        }
        return { company: mergedCached, costUsd: 0 }
      }
    }

    let costUsd = 0
    let merged = input.seed ?? null
    let hardError: string | undefined
    let litescrapeSucceeded = false
    if (slug) {
      // Run sequentially to avoid upstream 503 bursts when hitting litescrape concurrently for the same company.
      const compRes = await deps.client.run(
        'litescrape',
        '/linkedin/company',
        { queryParams: { company: slug } },
        signal
      )
      costUsd += compRes.costUsd
      if (compRes.ok && compRes.output) {
        litescrapeSucceeded = true
        const parsed = parseLitescrapeCompany(compRes.output, input.name ?? slug, slug)
        merged = mergeCompanies(merged, parsed)
      } else if (isHardMonidError(compRes)) {
        hardError = compRes.error
      }
      if (!signal?.aborted && !hardError && merged) {
        const postsRes = await deps.client.run(
          'litescrape',
          '/linkedin/company-posts',
          { queryParams: { company: slug, limit: 3 } },
          signal
        )
        costUsd += postsRes.costUsd
        if (postsRes.ok && postsRes.output) {
          litescrapeSucceeded = true
          const recentPosts = parseLitescrapePosts(postsRes.output)
          if (recentPosts.length > 0) {
            merged = MonidCompanySnapshotSchema.parse({
              ...merged,
              recentPosts,
              sources: [...new Set([...merged.sources, 'litescrape/linkedin/company-posts'])].slice(0, 6)
            })
          }
        } else if (isHardMonidError(postsRes)) {
          hardError = postsRes.error
        }
      }
    }

    if (merged && litescrapeSucceeded && gen === generation) {
      const storeKeys = companyCacheKeys([
        ...lookupKeys,
        merged.linkedinSlug,
        merged.domain,
        merged.name,
        slugFromDomainOrName(merged.domain, merged.name)
      ])
      for (const key of storeKeys) writeCache(companyCache, key, merged)
    }
    return { company: merged, costUsd, ...(hardError ? { error: hardError } : {}) }
  }

  async function enrichPerson(
    query: MonidAttendeeQuery,
    options: { includePosts?: boolean; signal?: AbortSignal } = {}
  ): Promise<{
    person: MonidPersonSnapshot
    companySeed: MonidCompanySnapshot | null
    costUsd: number
    error?: string
  }> {
    const gen = generation
    const email = query.email?.trim().toLowerCase() || null
    const directUrl = normalizeLinkedinPersonUrl(query.linkedinUrl)
    const nameKey = `${query.name.trim()}|${query.company ?? query.domain ?? ''}`.toLowerCase()
    const lookupKeys = [directUrl?.toLowerCase(), email, nameKey].filter((k): k is string => Boolean(k))
    const cacheKey = lookupKeys[0] ?? nameKey

    for (const k of lookupKeys) {
      const cached = readCache(personCache, k)
      if (cached && (!options.includePosts || cached.recentPosts.length > 0)) {
        return { person: { ...cached, cached: true }, companySeed: null, costUsd: 0 }
      }
    }

    let costUsd = 0
    let linkedinUrl = directUrl
    let companySeed: MonidCompanySnapshot | null = null
    let hunterHint: ReturnType<typeof parseHunterCombined> | null = null
    let lastError: string | undefined

    // Step 1: Email -> Hunter combined find ($0.0049, $0 on miss) gives company firmographics + tech stack + handle.
    if (email && domainOfEmail(email)) {
      const res = await deps.client.run('hunterio', '/combined/find', { queryParams: { email } }, options.signal)
      costUsd += res.costUsd
      if (res.ok && res.output) {
        hunterHint = parseHunterCombined(res.output)
        companySeed = hunterHint.company
        if (!linkedinUrl && hunterHint.linkedinUrl) linkedinUrl = hunterHint.linkedinUrl
      } else if (isHardMonidError(res)) {
        lastError = res.error
      }
    }

    // Step 2: Resolve LinkedIn URL via ploid/linkedin/search if still missing.
    if (!linkedinUrl && !lastError) {
      const companyFilter = query.company?.trim() || companySeed?.name || ''
      const filters: Record<string, unknown> = { keywords: query.name.trim() }
      if (companyFilter) filters.currentCompany = companyFilter
      const searchRes = await deps.client.run(
        'ploid',
        '/linkedin/search',
        { body: { filters, limit: 1 } },
        options.signal
      )
      costUsd += searchRes.costUsd
      if (searchRes.ok && searchRes.output) {
        linkedinUrl = parsePloidSearchFirstUrl(searchRes.output)
      } else if (isHardMonidError(searchRes)) {
        lastError = searchRes.error
      }
    }

    // Step 3: Full LinkedIn public profile via ploid/linkedin/profile ($0.01).
    let snapshot: MonidPersonSnapshot | null = null
    if (linkedinUrl && !lastError) {
      const profRes = await deps.client.run(
        'ploid',
        '/linkedin/profile',
        { queryParams: { url: linkedinUrl } },
        options.signal
      )
      costUsd += profRes.costUsd
      if (profRes.ok && profRes.output) {
        snapshot = parsePloidProfile(profRes.output, query.name)
      } else if (isHardMonidError(profRes)) {
        lastError = profRes.error
      }
    }

    // Step 4: Optional recent LinkedIn posts ($0.01, $0 if empty).
    if (snapshot && linkedinUrl && options.includePosts && !lastError) {
      const postsRes = await deps.client.run(
        'ploid',
        '/linkedin/posts',
        { queryParams: { identifier: linkedinUrl, limit: 3 } },
        options.signal
      )
      costUsd += postsRes.costUsd
      if (postsRes.ok && postsRes.output) {
        const recentPosts = parsePloidPosts(postsRes.output)
        if (recentPosts.length > 0) {
          snapshot = MonidPersonSnapshotSchema.parse({
            ...snapshot,
            recentPosts,
            sources: [...new Set([...snapshot.sources, 'ploid/linkedin/posts'])].slice(0, 6)
          })
        }
      } else if (isHardMonidError(postsRes)) {
        lastError = postsRes.error
      }
    }

    if (!snapshot) {
      const fallbackName = cleanText(hunterHint?.personName ?? query.name, 120) ?? query.name.trim().slice(0, 120)
      const fallbackHeadline = cleanText(
        hunterHint?.title ? `${hunterHint.title}${companySeed?.name ? ` at ${companySeed.name}` : ''}` : null,
        240
      )
      const fallbackCompany = cleanText(companySeed?.name ?? query.company, 120)
      snapshot = MonidPersonSnapshotSchema.parse({
        name: fallbackName,
        headline: fallbackHeadline,
        title: hunterHint?.title ?? null,
        company: fallbackCompany,
        seniority: hunterHint?.seniority ?? null,
        department: hunterHint?.department ?? null,
        location: hunterHint?.location ?? null,
        summary: null,
        linkedinUrl,
        followerCount: null,
        tenureStart: null,
        pastRoles: [],
        education: [],
        recentPosts: [],
        sources: hunterHint ? ['hunterio/combined/find'] : [],
        cached: false
      })
    } else if (hunterHint) {
      snapshot = MonidPersonSnapshotSchema.parse({
        ...snapshot,
        title: snapshot.title ?? hunterHint.title,
        company: snapshot.company ?? companySeed?.name ?? null,
        seniority: snapshot.seniority ?? hunterHint.seniority,
        department: snapshot.department ?? hunterHint.department,
        location: snapshot.location ?? hunterHint.location,
        sources: [...new Set([...snapshot.sources, 'hunterio/combined/find'])].slice(0, 6)
      })
    }

    if (snapshot.sources.length > 0 && gen === generation) {
      const storeKeys = new Set<string>([
        cacheKey,
        ...lookupKeys,
        ...(snapshot.linkedinUrl ? [snapshot.linkedinUrl.toLowerCase()] : []),
        `${snapshot.name.trim()}|${snapshot.company ?? query.domain ?? ''}`.toLowerCase()
      ])
      for (const k of storeKeys) writeCache(personCache, k, snapshot)
    }
    return { person: snapshot, companySeed, costUsd, ...(lastError ? { error: lastError } : {}) }
  }

  async function enrichMeeting(
    request: MonidMeetingPrepRequest,
    signal?: AbortSignal
  ): Promise<MonidMeetingPrepResult> {
    const boundedAttendees = request.attendees.slice(0, MONID_MAX_ATTENDEES_PER_MEETING)
    let totalCost = 0
    let companySeed: MonidCompanySnapshot | null = null
    let hardError: string | undefined
    const people: MonidPersonSnapshot[] = []

    const personResults = await Promise.all(
      boundedAttendees.map((att) =>
        enrichPerson(
          {
            ...att,
            company: att.company ?? request.company,
            domain: att.domain ?? request.domain ?? domainOfEmail(att.email) ?? undefined
          },
          { includePosts: request.includePosts, signal }
        )
      )
    )

    for (const r of personResults) {
      totalCost += r.costUsd
      people.push(r.person)
      if (!companySeed && r.companySeed) companySeed = r.companySeed
      if (!hardError && r.error) hardError = r.error
    }

    const inferredCompanyName = companySeed?.name ?? request.company ?? people.find((p) => p.company)?.company ?? null
    const inferredDomain =
      companySeed?.domain ??
      request.domain ??
      boundedAttendees.map((a) => domainOfEmail(a.email)).find((d): d is string => d !== null) ??
      null

    let company: MonidCompanySnapshot | null = companySeed
    if (!hardError && (inferredCompanyName || inferredDomain || companySeed?.linkedinSlug)) {
      const compRes = await enrichCompany(
        {
          name: inferredCompanyName,
          domain: inferredDomain,
          linkedinSlug: companySeed?.linkedinSlug,
          seed: companySeed
        },
        signal
      )
      totalCost += compRes.costUsd
      company = compRes.company
      if (!hardError && compRes.error) hardError = compRes.error
    }

    if (!hardError && signal?.aborted) {
      hardError = 'Lookup cancelled.'
    }

    return MonidMeetingPrepResultSchema.parse({
      ok: !hardError,
      subject: cleanText(request.subject, 240) ?? 'Meeting prep',
      generatedAtIso: new Date(now()).toISOString(),
      company,
      people,
      estimatedCostUsd: Math.round(totalCost * 1_000_000) / 1_000_000,
      ...(hardError ? { error: hardError } : {})
    })
  }

  return { enrichPerson, enrichCompany, enrichMeeting, reset }
}

export type MonidPrepService = ReturnType<typeof createMonidPrepService>
