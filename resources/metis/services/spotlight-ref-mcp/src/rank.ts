import { tokens, normalize, type ParsedQuery } from './query'
import { cut, type Reference } from './source'

export const RESULT_LIMIT = 5
export const TITLE_MAX = 80
export const WHY_MAX = 120

export interface Score {
  company: number
  tags: number
  overlap: number
  matchedTags: string[]
  matchedTokens: string[]
}

/** Company match outranks a topic match, which outranks loose word overlap. */
export function scoreReference(ref: Reference, query: ParsedQuery): Score {
  const matchedTags = matchTags(ref, query.terms)
  const matchedTokens = matchTokens(ref, query.terms)
  return {
    company: companyScore(ref, query.company),
    tags: matchedTags.length,
    overlap: matchedTokens.length,
    matchedTags,
    matchedTokens
  }
}

export function referenceTitle(ref: Reference): string {
  return cut(`${ref.client} · ${ref.project}`, TITLE_MAX)
}

export function referenceWhy(ref: Reference, score: Score): string {
  const parts: string[] = []
  if (score.company > 0) parts.push('Same client')
  else if (score.tags > 0) parts.push('Same topic')
  else parts.push('Text overlap')
  parts.push(ref.sector)
  for (const tag of score.matchedTags.slice(0, 2)) parts.push(tag)
  parts.push(String(ref.year))
  return cut(parts.join(', '), WHY_MAX)
}

export interface Ranked {
  reference: Reference
  title: string
  why: string
}

export function rankReferences(rows: readonly Reference[], query: ParsedQuery, limit: number): Ranked[] {
  const cap = Math.min(RESULT_LIMIT, Math.max(0, Math.floor(limit)))
  const ranked = rows.map((reference) => {
    const score = scoreReference(reference, query)
    return { reference, score }
  })
  const kept = ranked.filter((row) => keep(query, row.score))
  kept.sort((a, b) => compare(a.reference, a.score, b.reference, b.score))
  return kept.slice(0, cap).map((row) => ({
    reference: row.reference,
    title: referenceTitle(row.reference),
    why: referenceWhy(row.reference, row.score)
  }))
}

function keep(query: ParsedQuery, score: Score): boolean {
  if (query.kind === 'both' || query.kind === 'company') return score.company > 0
  if (query.kind === 'tags') return score.tags > 0
  return score.tags > 0 || score.overlap > 0
}

function compare(aRef: Reference, a: Score, bRef: Reference, b: Score): number {
  if (b.company !== a.company) return b.company - a.company
  if (b.tags !== a.tags) return b.tags - a.tags
  if (b.overlap !== a.overlap) return b.overlap - a.overlap
  if (bRef.year !== aRef.year) return bRef.year - aRef.year
  if (aRef.id < bRef.id) return -1
  if (aRef.id > bRef.id) return 1
  return 0
}

function companyScore(ref: Reference, company: string | undefined): number {
  if (!company) return 0
  const want = normalize(company)
  const have = normalize(ref.client)
  if (!want || !have) return 0
  if (want === have) return 2
  const wantTokens = tokens(company)
  const haveTokens = new Set(tokens(ref.client))
  if (wantTokens.length > 0 && wantTokens.every((token) => haveTokens.has(token))) return 1
  return 0
}

/** A topic hit is a whole topic, never a letter fragment of one, and never the raw query text. */
function matchTags(ref: Reference, terms: readonly string[]): string[] {
  const matched: string[] = []
  const seen = new Set<string>()
  for (const term of terms) {
    const topic = topicForTerm(ref, term)
    if (!topic) continue
    const key = normalize(topic)
    if (!key || seen.has(key)) continue
    seen.add(key)
    matched.push(topic)
  }
  return matched
}

function topicForTerm(ref: Reference, term: string): string | undefined {
  const norm = normalize(term)
  if (!norm) return undefined
  const exact = ref.topics.find((topic) => normalize(topic) === norm)
  if (exact) return exact
  const words = tokens(term)
  if (words.length === 0) return undefined
  return ref.topics.find((topic) => {
    const have = new Set(tokens(topic))
    return words.every((word) => have.has(word))
  })
}

function matchTokens(ref: Reference, terms: readonly string[]): string[] {
  const hay = new Set(
    tokens([ref.client, ref.project, ref.sector, ref.country, ref.summary, ref.outcome, ...ref.topics].join(' '))
  )
  const found: string[] = []
  for (const term of terms) {
    for (const word of tokens(term)) {
      if (hay.has(word) && !found.includes(word)) found.push(word)
    }
  }
  return found
}
