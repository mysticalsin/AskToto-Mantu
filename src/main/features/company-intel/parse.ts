/**
 * parse.ts: readers for what the sources answer. Each takes untrusted text or JSON and returns plain, small records.
 * Nothing here follows a link, runs a script or trusts a field: a field that is not the expected type is skipped.
 */

export interface RawEntry {
  title: string
  link: string
  /** `YYYY-MM-DD`, or null when the entry has no readable date. */
  date: string | null
  summary: string
  /** Optional RSS 2.0 `<source url="...">` origin address, when present and http(s). */
  sourceUrl?: string
  /** Optional RSS 2.0 `<source>` publisher label, when present. */
  sourceLabel?: string
}

const MAX_ENTRIES = 50

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[e.toLowerCase()] ?? all
  })
}

/** Text of an XML field: CDATA unwrapped, entities decoded, tags removed, spaces collapsed. */
function text(raw: string | undefined): string {
  if (!raw) return ''
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  // Tags are removed before and after decoding, so markup that arrives escaped is not kept either.
  return decode(unwrapped.replace(/<[^>]*>/g, ' '))
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim()
}

function field(block: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block)
  return m?.[1]
}

/** An ISO day from an RFC 822, ISO 8601 or similar date. Null when unreadable or out of any sane range. */
export function isoDay(raw: string | undefined | null): string | null {
  if (!raw) return null
  const ms = Date.parse(raw.trim())
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  const y = d.getUTCFullYear()
  return y >= 1990 && y <= 2100 ? d.toISOString().slice(0, 10) : null
}

function atomLink(block: string): string {
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1] ?? '')
  const pick = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0]
  return pick ? (/href=["']([^"']+)["']/i.exec(pick)?.[1] ?? '') : ''
}

function rssSource(block: string): { sourceUrl?: string; sourceLabel?: string } {
  const m = /<source\b([^>]*?)(?:\/>|>([\s\S]*?)<\/source>)/i.exec(block)
  if (!m) return {}
  const attrs = m[1] ?? ''
  const rawUrl = /url=["']([^"']+)["']/i.exec(attrs)?.[1]
  const decodedUrl = rawUrl ? decode(rawUrl).trim() : ''
  const sourceUrl = /^https?:\/\//i.test(decodedUrl) ? decodedUrl : undefined
  const sourceLabel = text(m[2]) || undefined
  return {
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(sourceLabel ? { sourceLabel } : {})
  }
}

/** RSS 2.0 and Atom entries, at most 50, as plain text. */
export function parseRss(xml: string): RawEntry[] {
  const out: RawEntry[] = []
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? []
  for (const block of blocks.slice(0, MAX_ENTRIES)) {
    const title = text(field(block, 'title'))
    const linkField = text(field(block, 'link'))
    const link = decode(linkField && /^https?:/i.test(linkField) ? linkField : atomLink(block)).trim()
    if (!title || !link) continue
    const source = rssSource(block)
    out.push({
      title,
      link,
      date: isoDay(
        text(field(block, 'pubDate')) ||
          text(field(block, 'updated')) ||
          text(field(block, 'published')) ||
          text(field(block, 'dc:date'))
      ),
      summary: text(field(block, 'description') ?? field(block, 'summary') ?? field(block, 'content')),
      ...source
    })
  }
  return out
}

/** The feed addresses a web page announces, resolved against the page. */
export function findFeedLinks(html: string, base: string): string[] {
  const out: string[] = []
  for (const m of html.slice(0, 200_000).matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0]
    if (!/rel=["']alternate["']/i.test(tag) || !/type=["']application\/(rss|atom)\+xml["']/i.test(tag)) continue
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1]
    if (!href) continue
    try {
      out.push(new URL(decode(href), base).href)
    } catch {
      // not a usable address
    }
  }
  return [...new Set(out)].slice(0, 4)
}

export interface GdeltEntry {
  title: string
  link: string
  date: string | null
  domain: string
}

/** GDELT `artlist` replies: `seendate` is `YYYYMMDDTHHMMSSZ`. */
export function parseGdelt(json: unknown): GdeltEntry[] {
  const list = (json as { articles?: unknown } | null)?.articles
  if (!Array.isArray(list)) return []
  const out: GdeltEntry[] = []
  for (const a of list.slice(0, 100)) {
    const e = a as Record<string, unknown> | null
    if (!e || typeof e.title !== 'string' || typeof e.url !== 'string' || typeof e.domain !== 'string') continue
    const m = typeof e.seendate === 'string' ? /^(\d{4})(\d{2})(\d{2})/.exec(e.seendate) : null
    if (!/^https?:\/\//i.test(e.url)) continue
    out.push({
      title: text(e.title),
      link: e.url,
      date: m ? `${m[1]}-${m[2]}-${m[3]}` : null,
      domain: e.domain.toLowerCase()
    })
  }
  return out
}

export interface Filing {
  form: string
  date: string
  description: string
  link: string
}

/** The recent filings in an EDGAR `submissions` document, each with the link to its main document. */
export function parseEdgarSubmissions(json: unknown): Filing[] {
  const root = json as { cik?: unknown; filings?: { recent?: Record<string, unknown> } } | null
  const recent = root?.filings?.recent
  const cik = String(root?.cik ?? '').replace(/^0+/, '')
  if (!recent || !/^\d{1,10}$/.test(cik)) return []
  const col = (k: string): unknown[] => (Array.isArray(recent[k]) ? (recent[k] as unknown[]) : [])
  const forms = col('form')
  const out: Filing[] = []
  for (let i = 0; i < Math.min(forms.length, 40); i++) {
    const form = forms[i]
    const date = col('filingDate')[i]
    const acc = col('accessionNumber')[i]
    const doc = col('primaryDocument')[i]
    const desc = col('primaryDocDescription')[i]
    if (typeof form !== 'string' || typeof date !== 'string' || typeof acc !== 'string' || typeof doc !== 'string')
      continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[\d-]{10,20}$/.test(acc) || !/^[\w.-]+$/.test(doc)) continue
    out.push({
      form,
      date,
      description: typeof desc === 'string' ? text(desc) : '',
      link: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${doc}`
    })
  }
  return out
}

export interface HtmlProfile {
  title: string
  description: string
}

const ERROR_PAGE =
  /\b(access denied|just a moment|attention required|forbidden|page not found|not found|403|404|cloudflare|captcha|verify you are human|domain for sale|parked)\b/i

/** Official title and meta description from a company's own HTML page when it publishes no RSS feed. */
export function parseHtmlProfile(html: string): HtmlProfile | null {
  const head = html.slice(0, 120_000)
  const rawTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]
  const title = text(rawTitle)
  let description = ''
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0]
    if (!/(?:name|property)=["'](?:description|og:description)["']/i.test(tag)) continue
    const content = /content=(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    const val = text(content?.[1] ?? content?.[2])
    if (val.length >= 20) {
      description = val
      break
    }
  }
  if (!description || ERROR_PAGE.test(title) || ERROR_PAGE.test(description)) return null
  return { title: title || description.slice(0, 100), description }
}

export interface WikiSummary {
  title: string
  description: string
  extract: string
  link: string
}

export function parseWikipediaSummary(json: unknown): WikiSummary | null {
  const j = json as Record<string, unknown> | null
  if (!j || j.type !== 'standard' || typeof j.title !== 'string' || typeof j.extract !== 'string') return null
  const page = (j.content_urls as { desktop?: { page?: unknown } } | undefined)?.desktop?.page
  return {
    title: text(j.title),
    description: typeof j.description === 'string' ? text(j.description) : '',
    extract: text(j.extract),
    link:
      typeof page === 'string' && /^https:\/\/[a-z.]*wikipedia\.org\//.test(page)
        ? page
        : `https://en.wikipedia.org/wiki/${encodeURIComponent(j.title.replace(/ /g, '_'))}`
  }
}

export interface JobPosting {
  title: string
  department: string
  location: string
  url: string
  date: string | null
}

const MAX_JOBS = 120

/** Public Greenhouse job board JSON (`boards-api.greenhouse.io/v1/boards/{slug}/jobs`). */
export function parseGreenhouseJobs(json: unknown): { total: number; jobs: JobPosting[] } {
  const list = (json as { jobs?: unknown } | null)?.jobs
  if (!Array.isArray(list)) return { total: 0, jobs: [] }
  const jobs: JobPosting[] = []
  for (const raw of list.slice(0, MAX_JOBS)) {
    const j = raw as Record<string, unknown> | null
    if (!j || typeof j.title !== 'string' || typeof j.absolute_url !== 'string' || !/^https:\/\//i.test(j.absolute_url))
      continue
    const loc =
      typeof (j.location as { name?: unknown } | null)?.name === 'string'
        ? text((j.location as { name: string }).name)
        : ''
    const depts = Array.isArray(j.departments) ? j.departments : []
    const deptName =
      typeof (depts[0] as { name?: unknown } | null)?.name === 'string' ? text((depts[0] as { name: string }).name) : ''
    jobs.push({
      title: text(j.title),
      department: deptName,
      location: loc,
      url: j.absolute_url.trim(),
      date: isoDay(
        typeof j.updated_at === 'string'
          ? j.updated_at
          : typeof j.first_published === 'string'
            ? j.first_published
            : null
      )
    })
  }
  return { total: list.length, jobs }
}

/** Public Lever postings JSON (`api.lever.co/v0/postings/{slug}?mode=json`). */
export function parseLeverPostings(json: unknown): { total: number; jobs: JobPosting[] } {
  if (!Array.isArray(json)) return { total: 0, jobs: [] }
  const jobs: JobPosting[] = []
  for (const raw of json.slice(0, MAX_JOBS)) {
    const j = raw as Record<string, unknown> | null
    if (!j || typeof j.text !== 'string' || typeof j.hostedUrl !== 'string' || !/^https:\/\//i.test(j.hostedUrl))
      continue
    const cats = (j.categories as Record<string, unknown> | null) ?? null
    const dept =
      typeof cats?.department === 'string'
        ? text(cats.department)
        : typeof cats?.team === 'string'
          ? text(cats.team)
          : ''
    const loc = typeof cats?.location === 'string' ? text(cats.location) : ''
    const createdMs = typeof j.createdAt === 'number' && Number.isFinite(j.createdAt) ? j.createdAt : null
    jobs.push({
      title: text(j.text),
      department: dept,
      location: loc,
      url: j.hostedUrl.trim(),
      date: createdMs !== null ? isoDay(new Date(createdMs).toISOString()) : null
    })
  }
  return { total: json.length, jobs }
}

/** Public Ashby job board JSON (`api.ashbyhq.com/posting-api/job-board/{slug}`). */
export function parseAshbyJobs(json: unknown): { total: number; jobs: JobPosting[] } {
  const list = (json as { jobs?: unknown } | null)?.jobs
  if (!Array.isArray(list)) return { total: 0, jobs: [] }
  const jobs: JobPosting[] = []
  for (const raw of list.slice(0, MAX_JOBS)) {
    const j = raw as Record<string, unknown> | null
    const url = typeof j?.jobUrl === 'string' ? j.jobUrl : typeof j?.applyUrl === 'string' ? j.applyUrl : ''
    if (!j || typeof j.title !== 'string' || !/^https:\/\//i.test(url)) continue
    const dept = typeof j.department === 'string' ? text(j.department) : typeof j.team === 'string' ? text(j.team) : ''
    const loc = typeof j.location === 'string' ? text(j.location) : ''
    jobs.push({
      title: text(j.title),
      department: dept,
      location: loc,
      url: url.trim(),
      date: isoDay(typeof j.publishedAt === 'string' ? j.publishedAt : null)
    })
  }
  return { total: list.length, jobs }
}
