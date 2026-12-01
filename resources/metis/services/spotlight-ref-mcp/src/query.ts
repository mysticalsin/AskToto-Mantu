/** Coach grammar is `company; tag, tag`, tags only, or a company name. Anything else is free text. */

export type QueryKind = 'both' | 'tags' | 'company' | 'free'

export interface ParsedQuery {
  kind: QueryKind
  company?: string
  terms: string[]
}

const HOSTILE = /[\p{Cc}\p{Cf}]/gu
const QUESTION = /^(what|which|who|whom|whose|how|why|when|where|show|find|list|tell)\b/i
const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'has', 'have', 'had', 'not',
  'but', 'its', 'into', 'over', 'under', 'than', 'then', 'also', 'our', 'their', 'your', 'you', 'how',
  'what', 'which', 'when', 'where', 'who', 'why', 'did', 'does', 'use', 'used', 'using', 'project', 'projects'
])

export function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(HOSTILE, '').replace(/\s+/g, ' ').trim()
}

/** Significant words, in first-seen order. Short tokens and stop words are dropped. */
export function tokens(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of normalize(text).split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw) || seen.has(raw)) continue
    seen.add(raw)
    out.push(raw)
  }
  return out
}

function isTag(part: string): boolean {
  const text = part.trim()
  if (text.length < 1 || text.length > 32 || /[;,]/.test(text)) return false
  return text.split(/\s+/).length <= 3
}

export function parseQuery(raw: string): ParsedQuery {
  const text = raw.normalize('NFKC').replace(HOSTILE, '').replace(/\s+/g, ' ').trim()
  if (!text) return { kind: 'free', terms: [] }
  const semi = text.indexOf(';')
  if (semi >= 0) {
    const company = text.slice(0, semi).trim()
    const parts = text
      .slice(semi + 1)
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    const companyOk = company.length >= 1 && company.length <= 120 && !company.includes(';')
    const tagsOk = parts.length >= 1 && parts.length <= 3 && parts.every(isTag)
    if (companyOk && tagsOk) return { kind: 'both', company, terms: parts }
    return { kind: 'free', terms: tokens(text) }
  }
  if (text.includes(',')) {
    const parts = text
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    if (parts.length >= 1 && parts.length <= 3 && parts.every(isTag)) return { kind: 'tags', terms: parts }
    return { kind: 'free', terms: tokens(text) }
  }
  const words = text.split(/\s+/).length
  if (text.length <= 120 && !text.includes('?') && words <= 8 && !QUESTION.test(text)) {
    return { kind: 'company', company: text, terms: [] }
  }
  return { kind: 'free', terms: tokens(text) }
}
