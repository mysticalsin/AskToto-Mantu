/**
 * Fact-guarded optional LLM dictation polish.
 *
 * Ensures that an optional fast AI polish pass on 'polished' surfaces can NEVER
 * mutate numbers, currencies, percentages, dates, URLs, emails, or capitalized
 * proper nouns. Any timeout, error, or fact drift falls back deterministically
 * to the input text.
 */
import { guardWordBoundaries, stripAssistantPreamble } from './quality-guard'

export const DEFAULT_FACT_GUARD_BUDGET_MS = 1_800

export type FactGuardedLlmInvoker = (text: string, prompt: string) => Promise<string> | string

export interface FactPreservationReport {
  readonly ok: boolean
  readonly reason?:
    | 'empty'
    | 'length-drift'
    | 'urls'
    | 'emails'
    | 'currencies'
    | 'percentages'
    | 'dates'
    | 'numbers'
    | 'proper-nouns'
}

export interface PolishWithFactGuardOptions {
  /** Explicit opt-in switch (defaults to true when caller invokes directly). */
  readonly enabled?: boolean
}

const URL_RE = /(?:https?:\/\/|mailto:)[^\s<>)"']+/giu
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu
const PERCENT_RE = /\b\d+(?:[.,]\d+)?\s*%/gu
const CURRENCY_SYMBOL_RE = /[€$£¥]\s*\d+(?:[.,]\d+)*/gu
const CURRENCY_CODE_RE = /\b\d+(?:[.,]\d+)*\s*(?:EUR|USD|GBP|CHF|CAD|JPY|AUD)\b/giu
const ISO_DATE_RE = /\b\d{4}-\d{1,2}-\d{1,2}\b/gu
const SLASH_DATE_RE = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gu
const MONTH_NAME =
  '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)'
const MONTH_DAY_RE = new RegExp(
  `\\b(?:${MONTH_NAME}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_NAME}\\.?(?:\\s+\\d{4})?)\\b`,
  'giu'
)
const QUARTER_RE = /\bQ[1-4](?:\s*\d{4})?\b/giu
const NUMBER_RE = /\b\d+(?:[.,]\d+)*(?:\/\d+)?(?:st|nd|rd|th)?\b/giu
const WORD_RE = /(?<![\p{L}\p{N}_])[\p{L}][\p{L}\p{N}\p{M}'’\-]*(?![\p{L}\p{N}_])/gu

const POLISH_SYSTEM_PROMPT =
  'Lightly polish grammar and punctuation for clarity. Keep every number, currency, percentage, date, URL, email, and proper noun completely unchanged. Return only the polished text.'

function stripUrlsAndEmails(text: string): string {
  return text.replace(URL_RE, ' ').replace(EMAIL_RE, ' ')
}

function normalizeUrl(raw: string): string {
  return raw.replace(/[.,!?;:]+$/u, '').toLowerCase()
}

function normalizeNumber(raw: string): string {
  // Collapse thousands separators like 1,200 -> 1200 while keeping decimals and fractions.
  return raw.toLowerCase().replace(/(\d),(?=\d{3}(?:\b|[.,]))/g, '$1')
}

function sortedCounts(items: readonly string[]): string[] {
  return [...items].sort()
}

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const sa = sortedCounts(a)
  const sb = sortedCounts(b)
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false
  }
  return true
}

function extractUrls(text: string): string[] {
  return (text.match(URL_RE) ?? []).map(normalizeUrl)
}

function extractEmails(text: string): string[] {
  return (text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase())
}

function extractPercentages(scrubbed: string): string[] {
  return (scrubbed.match(PERCENT_RE) ?? []).map((p) => normalizeNumber(p.replace(/\s+/g, '')))
}

function extractCurrencies(scrubbed: string): string[] {
  const sym = (scrubbed.match(CURRENCY_SYMBOL_RE) ?? []).map((c) => normalizeNumber(c.replace(/\s+/g, '')))
  const code = (scrubbed.match(CURRENCY_CODE_RE) ?? []).map((c) => normalizeNumber(c.replace(/\s+/g, '').toUpperCase()))
  return [...sym, ...code]
}

function extractDates(scrubbed: string): string[] {
  const iso = scrubbed.match(ISO_DATE_RE) ?? []
  const slash = scrubbed.match(SLASH_DATE_RE) ?? []
  const named = (scrubbed.match(MONTH_DAY_RE) ?? []).map((d) => d.replace(/[.,]/g, '').replace(/\s+/g, ' ').toLowerCase())
  const quarters = (scrubbed.match(QUARTER_RE) ?? []).map((q) => q.replace(/\s+/g, '').toUpperCase())
  return [...iso, ...slash, ...named, ...quarters]
}

function extractNumbers(scrubbed: string): string[] {
  return (scrubbed.match(NUMBER_RE) ?? []).map(normalizeNumber)
}

function isSentenceStart(text: string, offset: number): boolean {
  const before = text.slice(0, offset)
  return offset === 0 || /(?:^|[.!?:]\s+|\n+(?:[-*]\s+)?)[("'\u201C\u2018]*$/.test(before)
}

function isSpecialCaseEntity(word: string): boolean {
  // Acronyms (MEDDPICC, CEO, Q4) or internal capitals (ExCom, iOS, GraphQL, MacBook).
  return /^\p{Lu}[\p{Lu}\p{N}]{1,}$/u.test(word) || /\p{Ll}\p{Lu}/u.test(word)
}

function extractProperNouns(scrubbed: string): Set<string> {
  const nouns = new Set<string>()
  for (const match of scrubbed.matchAll(WORD_RE)) {
    const word = match[0]
    const offset = match.index ?? 0
    if (word === 'I' || word === "I'm" || word === "I've" || word === "I'll" || word === "I'd") continue
    if (isSpecialCaseEntity(word)) {
      nouns.add(word)
      continue
    }
    if (/^\p{Lu}/u.test(word) && !isSentenceStart(scrubbed, offset)) {
      nouns.add(word)
    }
  }
  return nouns
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function containsExactWord(text: string, word: string): boolean {
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(word)}(?![\\p{L}\\p{N}_])`, 'u')
  return re.test(text)
}

/**
 * Inspects whether `candidate` strictly preserves every factual entity in `original`.
 */
export function inspectFactPreservation(original: string, candidate: string): FactPreservationReport {
  const orig = original.trim()
  const cand = candidate.trim()
  if (!orig || !cand) return { ok: orig === cand, ...(orig === cand ? {} : { reason: 'empty' }) }

  if (orig.length >= 24 && (cand.length > orig.length * 1.85 || cand.length < orig.length * 0.45)) {
    return { ok: false, reason: 'length-drift' }
  }

  if (!sameMultiset(extractUrls(orig), extractUrls(cand))) return { ok: false, reason: 'urls' }
  if (!sameMultiset(extractEmails(orig), extractEmails(cand))) return { ok: false, reason: 'emails' }

  const origScrubbed = stripUrlsAndEmails(orig)
  const candScrubbed = stripUrlsAndEmails(cand)

  if (!sameMultiset(extractPercentages(origScrubbed), extractPercentages(candScrubbed))) {
    return { ok: false, reason: 'percentages' }
  }
  if (!sameMultiset(extractCurrencies(origScrubbed), extractCurrencies(candScrubbed))) {
    return { ok: false, reason: 'currencies' }
  }
  if (!sameMultiset(extractDates(origScrubbed), extractDates(candScrubbed))) {
    return { ok: false, reason: 'dates' }
  }
  if (!sameMultiset(extractNumbers(origScrubbed), extractNumbers(candScrubbed))) {
    return { ok: false, reason: 'numbers' }
  }

  const properNouns = extractProperNouns(origScrubbed)
  for (const noun of properNouns) {
    if (!containsExactWord(candScrubbed, noun)) {
      return { ok: false, reason: 'proper-nouns' }
    }
  }

  return { ok: true }
}

/**
 * Strictly verifies that numbers, currencies, percentages, dates, URLs, emails,
 * and capitalized proper nouns in `original` are preserved untouched in `candidate`.
 */
export function verifyFactPreservation(original: string, candidate: string): boolean {
  return inspectFactPreservation(original, candidate).ok
}

/**
 * Runs an optional fast LLM polish pass only when enabled and `surface === 'polished'`.
 * Falls back deterministically to `text` on timeout, error, boundary corruption, or
 * any fact-guard failure.
 */
export async function polishWithFactGuard(
  text: string,
  surface: string,
  invokeLlm: FactGuardedLlmInvoker | null | undefined,
  budgetMs = DEFAULT_FACT_GUARD_BUDGET_MS,
  options: PolishWithFactGuardOptions = {}
): Promise<string> {
  if (!text || text.trim().length === 0) return text
  if (options.enabled === false) return text
  if (surface !== 'polished') return text
  if (!invokeLlm) return text

  const safeBudget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : DEFAULT_FACT_GUARD_BUDGET_MS

  const candidate = await new Promise<string | null>((resolve) => {
    let settled = false
    const done = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => done(null), safeBudget)
    timer.unref?.()
    try {
      Promise.resolve(invokeLlm(text, POLISH_SYSTEM_PROMPT)).then(
        (result) => done(typeof result === 'string' ? result : null),
        () => done(null)
      )
    } catch {
      done(null)
    }
  })

  if (!candidate || candidate.trim().length === 0) return text
  const stripped = stripAssistantPreamble(candidate, text)
  if (!stripped || stripped.trim().length === 0) return text
  const guarded = guardWordBoundaries(text, stripped)
  if (guarded === text) return text
  return verifyFactPreservation(text, guarded) ? guarded : text
}
