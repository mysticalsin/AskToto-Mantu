import { shortDate } from '@shared/live-coach/company-intel'

export const BRAIN_BUDGET_MS = 350
const CACHE_TTL_MS = 15_000
const CACHE_MAX = 16
const CAP = { brain: 4, brainChars: 800, intel: 4, intelChars: 600, query: 240, source: 80, date: 40 }
const VERIFIED = new Set(['ok', 'partition-empty'])
export type BrainSearchHit = { text: string; source: string; date: string | null }
export type BrainLookup =
  | { ok: true; hits: BrainSearchHit[] }
  | { ok: false; reason: 'unverified' | 'failed' | 'empty' }
export type GroundedFactRef =
  | 'B1'
  | 'B2'
  | 'B3'
  | 'B4'
  | 'B5'
  | 'B6'
  | 'I1'
  | 'I2'
  | 'I3'
  | 'I4'
  | 'I5'
  | 'I6'
  | 'C1'
  | 'C2'
  | 'C3'
  | 'C4'
  | 'C5'
  | 'C6'
export interface GroundedFact extends BrainSearchHit {
  ref: GroundedFactRef
  kind: 'brain' | 'intel' | 'context'
}

interface CacheEntry {
  at: number
  hits: BrainSearchHit[]
}

const brainCache = new Map<string, CacheEntry>()

/** Clears the in-memory Brain grounding cache (mainly for tests). */
export function clearCoachGroundingCache(): void {
  brainCache.clear()
}

function cacheKey(query: string, redactSensitive: boolean): string {
  return `${redactSensitive ? '1' : '0'}:${query.toLowerCase().replace(/\s+/g, ' ').trim()}`
}

function readBrainCache(key: string, now: number): BrainSearchHit[] | null {
  const entry = brainCache.get(key)
  if (!entry) return null
  if (now < entry.at || now - entry.at >= CACHE_TTL_MS) {
    brainCache.delete(key)
    return null
  }
  return entry.hits
}

function writeBrainCache(key: string, hits: BrainSearchHit[], now: number): void {
  for (const [k, entry] of brainCache) {
    if (now < entry.at || now - entry.at >= CACHE_TTL_MS) brainCache.delete(k)
  }
  if (!brainCache.has(key) && brainCache.size >= CACHE_MAX) {
    const oldest = brainCache.keys().next().value
    if (oldest !== undefined) brainCache.delete(oldest)
  }
  brainCache.set(key, { at: now, hits })
}
export interface GroundingDeps {
  brainSearch: (query: string) => Promise<BrainLookup>
  expandQuery?: (query: string) => string
  intelHeld: () => { company: string; bullets: readonly { text: string; sourceName: string; date: string }[] } | null
  now: () => number
  redact: (text: string) => string
}

export function coachGroundingQuery(
  lines: readonly { speaker: string; text: string }[],
  company: string | null
): string {
  const last = lines.slice(-4)
  const them = last.filter((line) => line.speaker === 'them')
  const picked = them.length > 0 ? them : last
  return [company ?? '', ...picked.map((line) => line.text)].join(' ').replace(/\s+/g, ' ').trim().slice(0, CAP.query)
}

function clip(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : text.slice(0, max).trimEnd()
}
/** A file name reads as words; a meeting title stands as it is. */
function displaySource(source: string): string {
  if (!/\.md$/i.test(source)) return source
  const file = source.split(/[/\\]/).pop() ?? source
  return file.slice(0, -3).replace(/[-_]+/g, ' ').trim() || 'Notes'
}
/** Last inline cite on one sentence. Nothing else is allowed to name the meeting. */
function inlineCite(text: string): { source: string; date: string | null } | null {
  const found: { at: number; source: string; date: string | null }[] = []
  const re = /\[([^[\]]{1,120})\]|"([^"]{1,48})"\s*\(([^)]{1,24})\)/g
  for (const match of text.matchAll(re)) {
    const at = match.index ?? 0
    if (match[2]) found.push({ at, source: match[2].trim(), date: (match[3] ?? '').trim() })
    else {
      const inner = (match[1] ?? '').trim()
      // The date is at the end, so a title may hold commas. A date written another way needs the only comma.
      const dated = /^(.+),\s*(\d{4}-\d{2}-\d{2})$/.exec(inner) ?? /^([^,]+),\s*([^,]+)$/.exec(inner)
      if (dated) found.push({ at, source: displaySource(dated[1].trim()), date: dated[2].trim() })
      else if (inner) {
        found.push({ at, source: displaySource(inner), date: null })
      }
    }
  }
  const last = found.sort((a, b) => a.at - b.at)[found.length - 1]
  return last ? { source: last.source, date: last.date } : null
}
export function brainLookupFrom(result: {
  block: string
  matched: boolean
  recallStatus?: string
  sourceReferences: readonly { source: string; date?: string }[]
}): BrainLookup {
  // sourceReferences lists many records per entity. It is not a cite for line i.
  if (!result.recallStatus || !VERIFIED.has(result.recallStatus)) return { ok: false, reason: 'unverified' }
  const parts = result.block.split('"""')
  const body = (parts.length >= 2 ? parts[1] : '').trim()
  if (!body) return { ok: true, hits: [] }
  const hits: BrainSearchHit[] = []
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('(')) continue
    // A stop inside a cite ("Dr. Lee") does not end the sentence.
    for (const piece of line.split(/(?<=[.!?])\s+(?![^[\]]*\])/)) {
      const text = piece.trim()
      const cite = inlineCite(text)
      if (cite) hits.push({ text, source: cite.source, date: cite.date })
    }
  }
  return { ok: true, hits }
}
function asFacts(items: BrainSearchHit[], kind: 'brain' | 'intel', maxN: number, maxChars: number): GroundedFact[] {
  const out: GroundedFact[] = []
  let used = 0
  const letter = kind === 'brain' ? 'B' : 'I'
  for (const item of items) {
    if (out.length >= maxN || used >= maxChars) break
    const flat = item.text.replace(/\s+/g, ' ').trim()
    const text = flat.slice(0, maxChars - used)
    if (!text) continue
    used += text.length
    out.push({ ...item, text, ref: `${letter}${out.length + 1}` as GroundedFact['ref'], kind })
  }
  return out
}
async function lookupBrain(query: string, deps: GroundingDeps): Promise<{ ok: boolean; hits: BrainSearchHit[] }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const fail = (): BrainLookup => ({ ok: false, reason: 'failed' })
  try {
    const pending = Promise.resolve().then(() => deps.brainSearch(query))
    const settled = pending.then((value) => value, fail)
    const timeout = new Promise<BrainLookup>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: 'failed' }), BRAIN_BUDGET_MS)
    })
    const raced = await Promise.race([settled, timeout])
    return raced.ok && Array.isArray(raced.hits) ? { ok: true, hits: raced.hits } : { ok: false, hits: [] }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** On-device Brain plus cached company intel. Brain past 350ms, or an unverified owner, contributes nothing. */
export async function gatherCoachGrounding(
  input: { lines: readonly { speaker: string; text: string }[]; redactSensitive: boolean; companyHint?: string | null },
  deps: GroundingDeps
): Promise<GroundedFact[]> {
  const held = deps.intelHeld()
  const company = held?.company?.trim() || input.companyHint?.trim() || null
  const baseQuery = coachGroundingQuery(input.lines, company)
  const query = deps.expandQuery ? deps.expandQuery(baseQuery) : baseQuery
  const now = deps.now()
  const key = cacheKey(query, input.redactSensitive)
  const stamp = (text: string, source: string, date: string | null): BrainSearchHit => ({
    text,
    source: clip(source, CAP.source) || 'Notes',
    date: date?.trim() ? clip(shortDate(date.trim()), CAP.date) || null : null
  })
  let brainHits = readBrainCache(key, now)
  if (!brainHits) {
    const looked = await lookupBrain(query, deps)
    brainHits = looked.hits.map((hit) =>
      stamp(input.redactSensitive ? deps.redact(hit.text) : hit.text, hit.source, hit.date)
    )
    if (looked.ok) writeBrainCache(key, brainHits, now)
  }
  return [
    ...asFacts(brainHits, 'brain', CAP.brain, CAP.brainChars),
    ...asFacts(
      (held?.bullets ?? []).map((bullet) => stamp(bullet.text, bullet.sourceName, bullet.date)),
      'intel',
      CAP.intel,
      CAP.intelChars
    )
  ]
}
