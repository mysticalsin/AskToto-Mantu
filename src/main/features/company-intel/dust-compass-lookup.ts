/**
 * Zero-token MantuCompass Dust lookup: checks whether the user already ran MantuCompass research
 * for a company in Dust (read-only conversation history GET, zero LLM tokens spent). If Dust is
 * not connected or no prior MantuCompass conversation exists for the company, returns null silently.
 */
import type { PrepMemoryItem } from '@shared/live-coach/company-intel'
import { localDay } from '@shared/brain-decision-labels'

export interface MantuCompassLookupDeps {
  workspaceId: string
  apiKey: string
  baseUrl?: string
  /** Optional custom fetch transport (e.g. Electron net.fetch wrapped with egress policy). */
  fetchImpl?: typeof fetch
  fetchFn?: typeof fetch
  timeoutMs?: number
}

export interface MantuCompassHit {
  memory: PrepMemoryItem
  /** Additional crisp research bullets extracted from the existing MantuCompass output. */
  highlights: string[]
}

const COMPASS_RE = /mantu\s*compass/i
const DEFAULT_BASE_URL = 'https://dust.tt'
const DEFAULT_TIMEOUT_MS = 2_200
const MAX_CONVERSATIONS_SCAN = 25

function normalizeBaseUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  return trimmed && /^https:\/\//i.test(trimmed) ? trimmed : DEFAULT_BASE_URL
}

function companyRegex(company: string): RegExp {
  const escaped = company
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+')
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu')
}

function cleanLine(raw: string, max = 220): string {
  const s = raw
    .replace(/\u2014/g, ', ')
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length <= max ? s : `${s.slice(0, max - 3).trimEnd()}...`
}

function extractHighlights(markdown: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const rawLine of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const t = rawLine.trim()
    if (!t || /^#{1,4}\s/.test(t) || /^```/.test(t)) continue
    const line = cleanLine(t, 200)
    if (line.length < 18) continue
    const key = line.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(line)
    if (out.length >= 4) break
  }
  return out
}

interface DustConvSummary {
  sId?: string
  title?: string | null
  created?: number
  updated?: number
}

interface DustMessage {
  type?: string
  content?: string | null
  configuration?: { name?: string | null; sId?: string | null }
  mentions?: Array<{ configurationId?: string | null; name?: string | null }>
}

function formatDate(ts?: number): string | undefined {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return undefined
  const ms = ts > 1e12 ? ts : ts * 1000
  return localDay(new Date(ms))
}

async function fetchJson(
  fetchFn: typeof fetch,
  url: string,
  apiKey: string,
  signal: AbortSignal
): Promise<unknown | null> {
  const res = await fetchFn(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json'
    },
    signal
  })
  if (!res.ok) return null
  return res.json().catch(() => null)
}

/**
 * Checks existing Dust conversations (GET only, zero tokens consumed) for a prior MantuCompass
 * research thread mentioning `company`. Returns null if Dust is not connected or nothing matches.
 */
export async function findExistingMantuCompassResearch(
  company: string,
  deps: MantuCompassLookupDeps
): Promise<MantuCompassHit | null> {
  const trimmed = company.trim()
  const workspaceId = deps.workspaceId.trim()
  const apiKey = deps.apiKey.trim()
  if (trimmed.length < 2 || !workspaceId || !apiKey) return null

  const fetchFn = deps.fetchImpl ?? deps.fetchFn ?? fetch
  const baseUrl = normalizeBaseUrl(deps.baseUrl)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  try {
    const listUrl = `${baseUrl}/api/v1/w/${encodeURIComponent(workspaceId)}/assistant/conversations`
    const listed = (await fetchJson(fetchFn, listUrl, apiKey, ac.signal)) as {
      conversations?: DustConvSummary[]
    } | null
    const convs = Array.isArray(listed?.conversations) ? listed.conversations.slice(0, MAX_CONVERSATIONS_SCAN) : []
    if (convs.length === 0) return null

    const pat = companyRegex(trimmed)
    // Prefer conversations whose title already mentions both MantuCompass and the company,
    // then conversations whose title mentions the company (we verify MantuCompass inside the thread).
    const candidates = [
      ...convs.filter((c) => typeof c.title === 'string' && COMPASS_RE.test(c.title) && pat.test(c.title)),
      ...convs.filter((c) => typeof c.title === 'string' && pat.test(c.title) && !COMPASS_RE.test(c.title))
    ].slice(0, 3)

    const details = await Promise.all(
      candidates.map(async (conv) => {
        if (!conv.sId) return null
        const detailUrl = `${baseUrl}/api/v1/w/${encodeURIComponent(workspaceId)}/assistant/conversations/${encodeURIComponent(conv.sId)}`
        const detail = (await fetchJson(fetchFn, detailUrl, apiKey, ac.signal).catch(() => null)) as {
          conversation?: { title?: string | null; created?: number; content?: DustMessage[][] }
        } | null
        return { conv, detail }
      })
    )

    for (const entry of details) {
      if (!entry?.detail) continue
      const { conv, detail } = entry
      const batches = Array.isArray(detail.conversation?.content) ? detail.conversation.content : []
      const messages = batches.flatMap((b) => (Array.isArray(b) ? b : []))

      const compassReply = [...messages]
        .reverse()
        .find(
          (m) =>
            m.type === 'agent_message' &&
            typeof m.content === 'string' &&
            m.content.trim().length > 30 &&
            (COMPASS_RE.test(m.configuration?.name ?? '') ||
              COMPASS_RE.test(m.configuration?.sId ?? '') ||
              COMPASS_RE.test(conv.title ?? ''))
        )
      if (!compassReply?.content) continue
      const highlights = extractHighlights(compassReply.content)
      if (highlights.length === 0) continue

      const title = cleanLine(conv.title || detail.conversation?.title || `${trimmed} research`, 110)
      const date = formatDate(conv.updated ?? conv.created ?? detail.conversation?.created)
      return {
        memory: {
          title: `MantuCompass (Dust): ${title}`,
          ...(date ? { date } : {}),
          summary: highlights[0],
          source: 'research'
        },
        highlights
      }
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
