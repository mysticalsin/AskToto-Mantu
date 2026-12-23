/**
 * Pure, Electron-free eligibility, canonicalization, entity-locked matching, and response
 * quality rules for the Métis General Question Answer Cache.
 *
 * Design invariants:
 * - Fail-closed: only standalone general-knowledge questions with zero private/live/screen/
 *   meeting/brain/attachment/PII/time-sensitive context are eligible.
 * - High-precision matching: exact canonical matches hit in O(1); near-identical paraphrases
 *   require >= 3 content tokens, 100% numeric/quoted/distinctive-term preservation, and
 *   stopword-filtered Jaccard similarity >= 0.85.
 * - Zero regressions: switching language, /caveman register, mode, or custom system prompt
 *   never serves a mismatched cached answer.
 */

export const GENERAL_CACHE_SCHEMA_VERSION = 1
export const GENERAL_CACHE_MIN_PROMPT_CHARS = 6
export const GENERAL_CACHE_MAX_PROMPT_CHARS = 360
export const GENERAL_CACHE_MIN_ANSWER_CHARS = 12
export const GENERAL_CACHE_MAX_ANSWER_CHARS = 16_000
export const GENERAL_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const GENERAL_CACHE_MAX_ENTRIES = 300
export const GENERAL_CACHE_MAX_BYTES = 2 * 1024 * 1024

export interface GeneralCacheEligibilityInput {
  enabled: boolean
  mode: string
  prompt: string
  bypassCache?: boolean
  depth?: string
  kind?: string
  agentOverride?: string
  providerOverride?: string
  listeningActive: boolean
  historyLength: number
  hasAttachments: boolean
  hasImage: boolean
  hasVisionEvidence: boolean
  wantsScreenContext: boolean
  hasScreenContext: boolean
  hasTranscript: boolean
  hasMeetingContext: boolean
  hasBrainContext: boolean
  hasResearchContext: boolean
  conversationMode: string
  hasCustomSystemPrompt: boolean
  hasCustomModePrompt: boolean
  hasGeneralContextDocs: boolean
  provider?: string
  askFollowUpMemory?: boolean
  outputLanguage: string
  askCaveman: string
}

export interface GeneralCacheKey {
  scopeKey: string
  canonicalPrompt: string
  exactKey: string
  contentTokens: string[]
  lockedTokens: string[]
  numbers: string[]
  quoted: string[]
}

export type GeneralCacheEligibility = { eligible: true; key: GeneralCacheKey } | { eligible: false; reason: string }

export interface CachedGeneralAnswer {
  exactKey: string
  scopeKey: string
  canonicalPrompt: string
  contentTokens: string[]
  lockedTokens: string[]
  numbers: string[]
  quoted: string[]
  answer: string
  savedInputTokens: number
  savedOutputTokens: number
  createdAt: number
  lastHitAt: number
  hitCount: number
  /** Which model and step wrote it, so a cheaper answer is not served where a stronger one is due. */
  answeredBy?: { provider: string; model: string; tier: string; steppedUp: boolean }
}

export interface CacheMatchResult {
  entry: CachedGeneralAnswer
  matchKind: 'exact' | 'similar'
  similarity: number
}

const TIME_SENSITIVE_RE =
  /\b(today|tonight|now|right now|currently|at the moment|latest|recent|recently|this week|this month|this year|yesterday|tomorrow|weather|forecast|temperature|stock price|share price|market cap|exchange rate|crypto price|bitcoin price|breaking news|latest news|news about|who won|score of|live score|current time|what time is it|what date is|what day is|current president|current ceo|current prime minister|price of|how old is|in 202[5-9]|in 203\d)\b/i

const PERSONAL_OR_DEICTIC_RE =
  /\b(my|mine|our|ours|this screen|on screen|on my screen|this slide|this page|this window|this tab|this email|this message|this doc|this document|this file|this code|this error|this chart|this table|this meeting|this call|last call|last meeting|my calendar|my inbox|my notes|my email|my emails|my boss|my team|my client|our client|attached|attachment|clipboard|transcript|above|below|earlier|previous answer|rewrite this|summarize this|translate this|fix this|explain this|review this|debug this|refactor this|improve this)\b/i

const PII_OR_SECRET_RE =
  /([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b(?:sk-[a-z0-9_-]{12,}|ghp_[a-z0-9]{20,}|gho_[a-z0-9]{20,}|xox[baprs]-[a-z0-9-]{10,}|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}|Bearer\s+\S{12,})\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|\+?\d[\d\s().-]{8,}\d|\b\d{6,}\b|https?:\/\/\S*[?&=]\S*)/i

const REFUSAL_OR_ERROR_RE =
  /\b(as an ai language model|i cannot access|i don't have access to|i do not have access to|couldn't reach the provider|connection issue|rate-limited right now|usage limit reached|out of credit|try again later|an error occurred)\b/i

const LEADING_WRAPPER_RE =
  /^(?:(?:hey|hi|hello)\s+(?:metis|métis|there)[,\s!.:-]*|(?:metis|métis)[,\s!.:-]+|(?:quick question|please|pls|can you|could you|would you|will you|tell me|help me|i want to know|i need to know|do you know)\b[\s,:-]*)+/i

const CONTRACTION_PAIRS: readonly [RegExp, string][] = [
  [/\bwhat['’]s\b/gi, 'what is'],
  [/\bhow['’]s\b/gi, 'how is'],
  [/\bwho['’]s\b/gi, 'who is'],
  [/\bwhere['’]s\b/gi, 'where is'],
  [/\bwhen['’]s\b/gi, 'when is'],
  [/\bwhy['’]s\b/gi, 'why is'],
  [/\bit['’]s\b/gi, 'it is'],
  [/\bthat['’]s\b/gi, 'that is'],
  [/\bdon['’]t\b/gi, 'do not'],
  [/\bdoesn['’]t\b/gi, 'does not'],
  [/\bcan['’]t\b/gi, 'cannot'],
  [/\bwon['’]t\b/gi, 'will not'],
  [/\bisn['’]t\b/gi, 'is not'],
  [/\baren['’]t\b/gi, 'are not']
]

const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'am',
  'what',
  'how',
  'why',
  'when',
  'where',
  'which',
  'who',
  'whom',
  'do',
  'does',
  'did',
  'can',
  'could',
  'would',
  'should',
  'will',
  'shall',
  'may',
  'might',
  'to',
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'with',
  'about',
  'into',
  'from',
  'as',
  'between',
  'vs',
  'versus',
  'and',
  'or',
  'but',
  'if',
  'then',
  'than',
  'so',
  'that',
  'it',
  'its',
  'there',
  'their',
  'explain',
  'define',
  'describe',
  'give',
  'me',
  'tell',
  'please',
  'briefly',
  'short',
  'simple',
  'simply',
  'quickly',
  'mean',
  'means',
  'meaning',
  'definition',
  'work',
  'works',
  'used',
  'use',
  'using',
  // French common question wrappers/articles
  'le',
  'la',
  'les',
  'un',
  'une',
  'des',
  'du',
  'de',
  'd',
  'et',
  'ou',
  'en',
  'au',
  'aux',
  'pour',
  'par',
  'sur',
  'est',
  'sont',
  'que',
  'quoi',
  'quel',
  'quelle',
  'quels',
  'quelles',
  'comment',
  'pourquoi',
  'entre',
  'explique',
  'expliquer',
  'definition',
  'c',
  'qu'
])

/** Build the cache scope partition key so language/register switches never cross-pollinate. */
export function buildCacheScopeKey(outputLanguage: string, askCaveman: string): string {
  const lang = (outputLanguage || 'auto').trim().toLowerCase() || 'auto'
  const caveman = (askCaveman || 'off').trim().toLowerCase() || 'off'
  return `v${GENERAL_CACHE_SCHEMA_VERSION}|lang:${lang}|cav:${caveman}`
}

/** Canonicalize a general question for O(1) lookup while preserving entities and numbers. */
export function canonicalizeGeneralPrompt(raw: string): string {
  let s = raw.normalize('NFKC').trim()
  for (const [re, rep] of CONTRACTION_PAIRS) {
    s = s.replace(re, rep)
  }
  s = s.toLowerCase()
  // Strip repeated conversational prefixes like "Hey Metis, can you tell me..."
  let prev = ''
  while (s !== prev) {
    prev = s
    s = s.replace(LEADING_WRAPPER_RE, '').trim()
  }
  // Keep letters, digits, +, #, ., /, - inside tokens (e.g. c++, c#, node.js, ci/cd, capex/opex)
  s = s
    .replace(/[?!,;:"'“”‘’()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return s
}

function extractNumbers(raw: string): string[] {
  const matches = raw.match(/\d+(?:[.,]\d+)?/g) ?? []
  return Array.from(new Set(matches)).sort()
}

function extractQuoted(raw: string): string[] {
  const found: string[] = []
  const re = /["“]([^"”]{1,64})["”]|`([^`]{1,64})`/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    const val = (m[1] || m[2] || '').trim().toLowerCase()
    if (val) found.push(val)
  }
  return Array.from(new Set(found)).sort()
}

function extractContentTokens(canonical: string): string[] {
  const parts = canonical
    .split(/[^a-z0-9+#._/-]+/i)
    .map((t) => t.replace(/^[._/-]+|[._/-]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
  return Array.from(new Set(parts)).sort()
}

/**
 * Locked tokens are entities/proper nouns/acronyms/code identifiers from the original raw text
 * (e.g. France, Germany, CAPEX, OPEX, HTTP, GraphQL, React, Python) that MUST match 100% for
 * a fuzzy match to succeed. Prevents cross-entity collisions ("capital of France" vs "Germany").
 */
function extractLockedTokens(raw: string, contentTokens: string[]): string[] {
  const locked = new Set<string>()
  const words = raw.normalize('NFKC').match(/[A-Za-z0-9+#._/-]{2,}/g) ?? []
  words.forEach((word, idx) => {
    const clean = word.replace(/^[._/-]+|[._/-]+$/g, '')
    if (clean.length < 2) return
    const lower = clean.toLowerCase()
    if (STOPWORDS.has(lower)) return
    const isAllCaps = clean.length >= 2 && clean === clean.toUpperCase() && /[A-Z]/.test(clean)
    const isMidSentenceCap = idx > 0 && /^[A-Z][a-z]/.test(clean)
    const hasSpecialCodeChar = /[+#._/]/.test(clean) || /[a-z][A-Z]/.test(clean)
    if (isAllCaps || isMidSentenceCap || hasSpecialCodeChar) {
      locked.add(lower)
    }
  })
  // Also lock rare/long technical nouns (>= 5 chars) when there are few tokens so
  // "what is photosynthesis" never matches "what is mitosis"
  if (contentTokens.length <= 4) {
    for (const t of contentTokens) {
      if (t.length >= 4) locked.add(t)
    }
  }
  return Array.from(locked).sort()
}

/** Build the structured cache key for a prompt + output scope. */
export function buildGeneralCacheKey(rawPrompt: string, outputLanguage: string, askCaveman: string): GeneralCacheKey {
  const scopeKey = buildCacheScopeKey(outputLanguage, askCaveman)
  const canonicalPrompt = canonicalizeGeneralPrompt(rawPrompt)
  const contentTokens = extractContentTokens(canonicalPrompt)
  const lockedTokens = extractLockedTokens(rawPrompt, contentTokens)
  const numbers = extractNumbers(rawPrompt)
  const quoted = extractQuoted(rawPrompt)
  const exactKey = `${scopeKey}::${canonicalPrompt}`
  return { scopeKey, canonicalPrompt, exactKey, contentTokens, lockedTokens, numbers, quoted }
}

/** Fail-closed eligibility gate: returns `{ eligible: true, key }` ONLY for pure general questions. */
export function evaluateGeneralCacheEligibility(input: GeneralCacheEligibilityInput): GeneralCacheEligibility {
  if (!input.enabled) return { eligible: false, reason: 'disabled' }
  if (input.bypassCache) return { eligible: false, reason: 'bypass' }
  if (input.mode !== 'answer') return { eligible: false, reason: 'non-answer-mode' }
  if (input.depth) return { eligible: false, reason: 'deeper' }
  if (input.kind === 'factcheck') return { eligible: false, reason: 'factcheck' }
  if (input.agentOverride || input.providerOverride) return { eligible: false, reason: 'override' }
  // Server-side Dust conversations rely on every turn reaching Dust when follow-up memory is on.
  if (input.provider === 'dust' && input.askFollowUpMemory) return { eligible: false, reason: 'dust-memory' }
  if (input.listeningActive) return { eligible: false, reason: 'live-meeting' }
  if (input.historyLength > 0) return { eligible: false, reason: 'multi-turn' }
  if (input.hasAttachments) return { eligible: false, reason: 'attachments' }
  if (input.hasImage || input.hasVisionEvidence || input.wantsScreenContext || input.hasScreenContext) {
    return { eligible: false, reason: 'screen-context' }
  }
  if (input.hasTranscript || input.hasMeetingContext) return { eligible: false, reason: 'meeting-context' }
  if (input.hasBrainContext || input.hasResearchContext) return { eligible: false, reason: 'personal-context' }
  if (input.conversationMode !== 'general') return { eligible: false, reason: 'non-general-persona' }
  if (input.hasCustomSystemPrompt || input.hasCustomModePrompt || input.hasGeneralContextDocs) {
    return { eligible: false, reason: 'custom-prompt' }
  }

  const trimmed = input.prompt.trim()
  if (trimmed.length < GENERAL_CACHE_MIN_PROMPT_CHARS) return { eligible: false, reason: 'too-short' }
  if (trimmed.length > GENERAL_CACHE_MAX_PROMPT_CHARS) return { eligible: false, reason: 'too-long' }
  if (trimmed.includes('\n')) return { eligible: false, reason: 'multiline-payload' }
  if (TIME_SENSITIVE_RE.test(trimmed)) return { eligible: false, reason: 'time-sensitive' }
  if (PERSONAL_OR_DEICTIC_RE.test(trimmed)) return { eligible: false, reason: 'personal-or-deictic' }
  if (PII_OR_SECRET_RE.test(trimmed)) return { eligible: false, reason: 'pii-or-secret' }

  const key = buildGeneralCacheKey(trimmed, input.outputLanguage, input.askCaveman)
  if (key.canonicalPrompt.length < 4 || key.contentTokens.length === 0) {
    return { eligible: false, reason: 'empty-canonical' }
  }
  return { eligible: true, key }
}

/** Validate an LLM answer before caching it so errors, blanks, or refusals are never memorized. */
export function isCacheableGeneralAnswer(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < GENERAL_CACHE_MIN_ANSWER_CHARS) return false
  if (trimmed.length > GENERAL_CACHE_MAX_ANSWER_CHARS) return false
  if (REFUSAL_OR_ERROR_RE.test(trimmed)) return false
  return true
}

function sameSorted(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function jaccard(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  const setB = new Set(b)
  let inter = 0
  for (const item of a) {
    if (setB.has(item)) inter++
  }
  const union = a.length + b.length - inter
  return union > 0 ? inter / union : 0
}

/**
 * Match a query key against active cached entries (already filtered or checked for TTL).
 * Stage A: O(1) exact canonical key match.
 * Stage B: Entity-locked high-precision fuzzy match (>= 3 content tokens, 100% locked/numeric/
 * quoted equality, Jaccard >= 0.85).
 */
export function matchGeneralCacheEntry(
  key: GeneralCacheKey,
  entries: readonly CachedGeneralAnswer[],
  nowMs: number,
  ttlMs = GENERAL_CACHE_TTL_MS
): CacheMatchResult | null {
  // Stage A: exact canonical match
  for (const entry of entries) {
    if (entry.exactKey === key.exactKey) {
      if (nowMs - entry.createdAt <= ttlMs) {
        return { entry, matchKind: 'exact', similarity: 1 }
      }
    }
  }

  // Stage B: entity-locked high-precision paraphrase match (requires >= 3 content tokens)
  if (key.contentTokens.length < 3) return null
  let best: CacheMatchResult | null = null
  for (const entry of entries) {
    if (entry.scopeKey !== key.scopeKey) continue
    if (nowMs - entry.createdAt > ttlMs) continue
    if (entry.contentTokens.length < 3) continue
    if (!sameSorted(key.numbers, entry.numbers)) continue
    if (!sameSorted(key.quoted, entry.quoted)) continue
    if (!sameSorted(key.lockedTokens, entry.lockedTokens)) continue
    const sim = jaccard(key.contentTokens, entry.contentTokens)
    if (sim >= 0.85 && (!best || sim > best.similarity)) {
      best = { entry, matchKind: 'similar', similarity: sim }
    }
  }
  return best
}

/** Deterministic token estimate used only when a provider omits input/output token counts. */
export function estimateTokensForText(text: string): number {
  const len = text.trim().length
  return len > 0 ? Math.max(1, Math.ceil(len / 4)) : 0
}
