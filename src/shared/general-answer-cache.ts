/**
 * Pure, Electron-free eligibility, canonicalization, matching and response quality rules for
 * the Métis answer cache. A wrong hit costs far more than a miss, so every rule fails closed.
 *
 * Design invariants:
 * - Only a standalone question is eligible: no live meeting, screen, attachment or follow-up.
 * - Matching is exact after removing politeness. Word order, question word and language all count.
 * - Changing facts, pointing words and (outside meeting answers) named people are never saved.
 */

import { fnv1a } from './hash'

export const GENERAL_CACHE_SCHEMA_VERSION = 3
export const GENERAL_CACHE_MIN_PROMPT_CHARS = 6
export const GENERAL_CACHE_MAX_PROMPT_CHARS = 360
export const GENERAL_CACHE_MIN_ANSWER_CHARS = 12
export const GENERAL_CACHE_MAX_ANSWER_CHARS = 16_000
export const GENERAL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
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
  /** What the instructions say about the person (profile, coding level): a change is a miss. */
  persona?: string
  /** The second brain answered this from meetings, so names and "our" are allowed: its sources are re-checked. */
  fromMeetings?: boolean
}

/** What must still be true for a saved answer to be served. Built and checked in main. */
export interface AnswerBasis {
  /** Signed-in owner and second-brain revision when it was written. */
  brain: string
  /** Set only for an answer built on meetings. */
  meetings?: {
    corpus: string
    sources: { source: string; sourceRootId: string; sourceDigest: string }[]
    records: { kind: 'person' | 'account' | 'deal'; slug: string; digest: string }[]
  }
}

export interface GeneralCacheKey {
  scopeKey: string
  canonicalPrompt: string
  exactKey: string
  basis?: AnswerBasis
  /** How many meetings had been withdrawn when the question was asked: one more since, and it is not saved. */
  withdrawals?: number
}

export type GeneralCacheEligibility = { eligible: true; key: GeneralCacheKey } | { eligible: false; reason: string }

export interface CachedGeneralAnswer {
  exactKey: string
  scopeKey: string
  canonicalPrompt: string
  basis?: AnswerBasis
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

// The four word lists are matched on lower-case text without accents, so French needs no accented forms.
/** True only at the moment it is asked. */
const CLOCK_RE =
  /\b(today|tonight|now|currently|at the moment|latest|newest|recent|recently|upcoming|coming|next|last|ago|past (week|month|quarter|year|few|\d+)|previous (week|month|quarter|year|meeting|call)|so far|to date|ytd|until|days (left|remaining)|(semaine|mois|annee|trimestre|an) passee?|a ce jour|jusqu'a|d'ici|still|yet|anymore|deadline|this (week|month|quarter|year)|yesterday|tomorrow|weather|forecast|temperature|exchange rate|news|who won|score of|live score|what time|what date|what day|current|how old|in 20\d\d|aujourd'?hui|ce (matin|soir)|maintenant|actuel(le)?s?|actuellement|en ce moment|derniere?s?|prochaine?s?|cette (semaine|annee)|ce (mois|trimestre)|hier|demain|meteo|actualites?|quelle heure|quel jour|echeance|encore|toujours)\b/

/** Changes in the world. An answer built on meetings may still hold it: a changed meeting is already a miss. */
const WORLD_FACT_RE =
  /\b(ceo|cfo|cto|coo|cio|chro|president|prime minister|chair(man|woman|person)?|managing director|general manager|head of|minister|mayor|governor|champion|who (leads|runs|heads|owns|manages|founded)|how much|how many|costs?|prices?|pricing|rates?|salar(y|ies)|wages?|revenue|turnover|headcount|valuation|population|market|shares?|stocks?|crypto|bitcoin|versions?|releases?|law|legal|tax(es)?|vat|regulation|pdg|dg|directeur|directrice|premier ministre|ministre|maire|qui dirige|combien|prix|tarifs?|couts?|coute|taux|salaires?|chiffre d'affaires|effectifs?|loi|impots?|tva)\b/

/** Points at something that is not in the question (the screen, a file, an earlier turn). */
const DEICTIC_RE =
  /\b(this|that|these|those|it|its|them|they|their|theirs|he|she|him|her|his|here|there|on screen|my screen|my (calendar|inbox|notes|emails?)|attached|attachment|clipboard|transcript|above|below|earlier|previous answer|ca|cela|ceci|eux|celui|celle|ceux|celles|cette|cet|ces|ici|il|elle|ils|elles|lui|leurs?|ci-(joint|dessus|dessous))\b|\bce (?!qu)[a-z]/

/** About the asker: only the second brain can answer it. */
const OWN_RE = /\b(my|mine|our|ours|we|us|mon|ma|mes|notre|nos|nous|moi|je)\b/

/** A person's name: two capitalised words after the first word, a title, or "who is Name". */
const NAME_RE =
  /(?<=\S\s)\p{Lu}\p{Ll}+[ '-]\p{Lu}\p{Ll}+|\b(Mr|Mrs|Ms|Mme|Dr|M\.)\s*\p{Lu}|\b([Ww]ho(?: is|['’]s)|[Qq]ui est) \p{Lu}/u

/** "The capital of New Zealand" names a place, though it is spelled like a person's name. Nothing may follow it. */
const CAPITAL_OF_PLACE_RE =
  /^[Ww]hat(?: is|['’]s) the capital (?:city )?of (?:the )?\p{Lu}\p{Ll}+(?:[ -](?:and )?\p{Lu}\p{Ll}+){0,3}\s*\??$/u

const namesPerson = (prompt: string): boolean => !CAPITAL_OF_PLACE_RE.test(prompt) && NAME_RE.test(prompt)

/** Words that point at what is open on the screen right now. */
const ON_SCREEN_RE =
  /\b(screen|screenshot|ecran|this|these|here|cet|cette|ces|ici)\b|\bce (?!qu)[a-z]|\b(the|my|la|le|l'|mon|ma) ?(slide|page|window|tab|chart|graph|diagram|table|spreadsheet|image|picture|document|email|message|code|error|deck|dashboard|form|paragraph|sentence|diapo|fenetre|onglet|tableau|graphique|courriel|erreur)s?\b/

/** Lower case, no accents, plain apostrophes: the form every word list above is written in. */
const plainText = (text: string): string =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'")

/** An order to work on something that the words do not hold. */
const ORDER_RE =
  /^(translate|summari[sz]e|rewrite|rephrase|shorten|expand|improve|continue|reply|answer|solve|fix|check|review|proofread|correct|finish|complete|traduis|resume|reformule|corrige|reponds|ameliore)\b/

/** Words that say how a question is asked, or name a thing only another sentence could point out. */
const VAGUE_WORDS = new Set(
  (
    'a an the is are was were be of in on at to for from with and or between do does did can could should would will ' +
    'how why who whom when where what which me i you it explain define describe mean means meaning work works please ' +
    'give tell show make difference main key common some any all wrong right good total answer result next mistake ' +
    'mistakes error errors problem problems issue issues summary point points option options risk risks cost costs ' +
    'benefit benefits step steps reason reasons idea ideas question questions thing things deal value number date ' +
    'name list detail details author title row column line section qu est ce que qui quoi un une des de du la le les ' +
    'l d c entre chez comment fonctionne marche pourquoi explique quelle quel ' +
    'pros cons advantages disadvantages downsides tradeoffs best good practices action items alternative alternatives ' +
    'recommended approach way method solution simple simply short brief version terms words ' +
    'pick choose select reply respond think say happening see choisir repondre dois faut'
  ).split(' ')
)

const specificWords = (plain: string): number =>
  (plain.match(/[\p{L}\p{N}+#]+/gu) ?? []).filter((word) => !VAGUE_WORDS.has(word)).length

/** "What's the total?", "translate to French": what it is about is somewhere else. */
function leavesItsSubjectOut(plain: string): boolean {
  const said = plain.replace(LEADING_WRAPPER_RE, '')
  const words = specificWords(said)
  return ORDER_RE.test(said) || words === 0 || (words < 2 && /\bthe\b/.test(said))
}

/** The ways a question is put in full. */
const FULL_QUESTION_RE =
  /^(what (is|are|does)|explain|define|describe|how does [\w ]+ works?\b|how [\w ]+ works|who (wrote|invented|discovered|painted|composed|founded)|difference between|qu'est-ce qu(e|')|c'est quoi|explique|comment (fonctionne|marche)|quelle (est )?(la )?difference|qui a (ecrit|invente|decouvert|peint))\b/

/** "Explain in plain English", "explain to a child": how to say it, and not what. */
const HOW_TO_SAY_IT_RE =
  /^(explain|describe|define|explique) (in|like|with|as|using|by|to|for|without|via|avec|en|comme|sans|pour|a un|a une)\b/

/** Words a follow-up asks with ("some real examples", "a typical timeline"): the subject was said before. */
const FOLLOW_UP_RE =
  /\b(some|any|your|typical|usual|good|bad|right|realistic|reasonable|fair|appropriate|suitable|expected|likely|real|concrete|practical|specific|examples?|samples?|counter\w*|follow|objections?|arguments?|votre|ton|exemples?|concrets?|concretes?|pratiques?|typiques?|habituel\w*|bons?|bonnes?|realistes?)\b/

/** Words that lean on an earlier turn. "The capital of X" says which capital; a bare "the flow" does not. */
const LEANS_BACK_RE =
  /\b(else|other|another|more|again|instead|same|too|either|one|ones|former|latter|both|each|previous|above|better|worse|autre|autres|aussi|encore|plutot|meme)\b|\bthe\b(?! (difference between|\w+ of)\b)/

/**
 * A question that means the same whatever was said before it, so it can go without the conversation and its answer
 * be saved. Strict on purpose: a miss costs one model call, a wrong "yes" costs a wrong answer.
 */
export function standsAlone(prompt: string): boolean {
  const said = plainText(prompt.trim()).replace(LEADING_WRAPPER_RE, '')
  if (!FULL_QUESTION_RE.test(said) || HOW_TO_SAY_IT_RE.test(said)) return false
  return !LEANS_BACK_RE.test(said) && !FOLLOW_UP_RE.test(said) && !leavesItsSubjectOut(said) && specificWords(said) >= 2
}

/**
 * Whether a typed question uses the screen. 'asks': it points at it. 'may': it is about something of the owner's or
 * of the moment, so what is on screen can help. 'no': it stands on its own, so it is sent without the screen and its
 * answer can be saved. Background screen context used to mark every question, so nothing was ever saved.
 */
export function typedScreenUse(prompt: string): 'asks' | 'may' | 'no' {
  const plain = plainText(prompt.trim())
  if (ON_SCREEN_RE.test(plain)) return 'asks'
  const own = [CLOCK_RE, DEICTIC_RE, WORLD_FACT_RE, OWN_RE].some((re) => re.test(plain))
  return own || leavesItsSubjectOut(plain) || namesPerson(prompt.trim()) || plain.includes('\n') ? 'may' : 'no'
}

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

/** Build the cache scope partition key so language, register or persona switches never cross over. */
export function buildCacheScopeKey(outputLanguage: string, askCaveman: string, persona = ''): string {
  const lang = (outputLanguage || 'auto').trim().toLowerCase() || 'auto'
  const caveman = (askCaveman || 'off').trim().toLowerCase() || 'off'
  const who = persona.trim() ? `|who:${fnv1a(persona).toString(36)}` : ''
  return `v${GENERAL_CACHE_SCHEMA_VERSION}|lang:${lang}|cav:${caveman}${who}`
}

/** Canonicalize a general question for O(1) lookup while preserving entities and numbers. */
export function canonicalizeGeneralPrompt(raw: string): string {
  // NFKC turns "10⁶" into "106": a raised or lowered sign is marked first.
  let s = raw
    .replace(/[\u00b2\u00b3\u00b9\u2070-\u209f]+/g, (sign) => `^${sign}`)
    .normalize('NFKC')
    .trim()
  for (const [re, rep] of CONTRACTION_PAIRS) {
    s = s.replace(re, rep)
  }
  // "MB" and "Mb", "MW" and "mW", "5M" and "5m" are different amounts: how they were written stays in the key.
  const units = s.match(/(?<![A-Za-z])(?:[kKmMgGtTpP][bB](?:ps|it)?|[mM][wW]h?)(?![A-Za-z])|(?<=\d ?)[mM](?![A-Za-z])/g)
  s = s.toLowerCase()
  // Strip repeated conversational prefixes like "Hey Metis, can you tell me..."
  let prev = ''
  while (s !== prev) {
    prev = s
    s = s.replace(LEADING_WRAPPER_RE, '').trim()
  }
  // Only the punctuation around a word goes. A sign on its own (':', ??, ?.) or inside one (std::vector,
  // !important, "5!", "1,5") is what is asked about. A lone "?" ending the question is French spacing.
  const tokens = s.split(/\s+/)
  if (tokens.at(-1) === '?') tokens.pop()
  s = tokens
    .map((token) => (/[\p{L}\p{N}]/u.test(token) ? token.replace(/^["'“‘]+|(?:[?;:,."'”’]|(?<!\d)!)+$/g, '') : token))
    .filter(Boolean)
    .join(' ')
  return units ? `${s} |${units.join(' ').slice(0, 30)}` : s
}

/** Build the structured cache key for a prompt + output scope. */
export function buildGeneralCacheKey(
  rawPrompt: string,
  outputLanguage: string,
  askCaveman: string,
  persona?: string
): GeneralCacheKey {
  const scopeKey = buildCacheScopeKey(outputLanguage, askCaveman, persona)
  const canonicalPrompt = canonicalizeGeneralPrompt(rawPrompt)
  return { scopeKey, canonicalPrompt, exactKey: `${scopeKey}::${canonicalPrompt}` }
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
  if ((input.hasBrainContext && !input.fromMeetings) || input.hasResearchContext)
    return { eligible: false, reason: 'personal-context' }
  if (input.conversationMode !== 'general') return { eligible: false, reason: 'non-general-persona' }
  if (input.hasCustomSystemPrompt || input.hasCustomModePrompt || input.hasGeneralContextDocs) {
    return { eligible: false, reason: 'custom-prompt' }
  }

  const trimmed = input.prompt.trim()
  if (trimmed.length < GENERAL_CACHE_MIN_PROMPT_CHARS) return { eligible: false, reason: 'too-short' }
  if (trimmed.length > GENERAL_CACHE_MAX_PROMPT_CHARS) return { eligible: false, reason: 'too-long' }
  if (trimmed.includes('\n')) return { eligible: false, reason: 'multiline-payload' }
  const plain = plainText(trimmed)
  if (CLOCK_RE.test(plain)) return { eligible: false, reason: 'time-sensitive' }
  if (DEICTIC_RE.test(plain)) return { eligible: false, reason: 'personal-or-deictic' }
  if (!input.fromMeetings) {
    if (WORLD_FACT_RE.test(plain)) return { eligible: false, reason: 'time-sensitive' }
    if (OWN_RE.test(plain)) return { eligible: false, reason: 'personal-or-deictic' }
    if (namesPerson(trimmed)) return { eligible: false, reason: 'named-person' }
  }
  if (PII_OR_SECRET_RE.test(trimmed)) return { eligible: false, reason: 'pii-or-secret' }

  const key = buildGeneralCacheKey(trimmed, input.outputLanguage, input.askCaveman, input.persona)
  if (key.canonicalPrompt.length < 4) {
    return { eligible: false, reason: 'empty-canonical' }
  }
  return { eligible: true, key }
}

/** A whole answer can be one fact: "Canberra", "330 m". Anything else that short is a reply, not an answer. */
const SHORT_FACT_RE = /^(\*\*)?(\p{Lu}\p{Ll}{2,}(?:[ -]\p{Lu}\p{Ll}+)?|\d+(?:[.,]\d+)? ?[\p{L}%°]{0,3})\1\.?$/u
const NOT_A_FACT_RE =
  /^\W*(yes|yeah|yep|nope|nah|sure|okay|done|maybe|unknown|none|unsure|sorry|not|it|the|which|what|who|why|how|hmm|error|pardon|depends|oui|non|peut)\b/i
/** A bare verdict or greeting, which only means something next to the question as it was put. */
const BARE_REPLY_RE =
  /^\W*(absolutely|certainly|definitely|indeed|exactly|correct|incorrect|right|wrong|true|false|probably|possibly|perhaps|likely|unlikely|unclear|nothing|nobody|never|always|both|neither|thanks|hello|bonjour|merci|absolument|certainement|exactement|exact|vrai|faux|aucun|rien|loading|timeout|forbidden|unauthorized)\W*$/i

/** Validate an LLM answer before caching it so errors, blanks, or refusals are never memorized. */
export function isCacheableGeneralAnswer(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < GENERAL_CACHE_MIN_ANSWER_CHARS)
    return (
      SHORT_FACT_RE.test(trimmed) && ![NOT_A_FACT_RE, BARE_REPLY_RE].some((re) => re.test(trimmed.replace(/\*/g, '')))
    )
  if (trimmed.length > GENERAL_CACHE_MAX_ANSWER_CHARS) return false
  if (REFUSAL_OR_ERROR_RE.test(trimmed)) return false
  return true
}

/** The one rewording that is certain: the two English ways to ask for a difference. */
export const sameAsk = (exactKey: string): string =>
  exactKey.replace(/::(?:(?:what is|explain|describe) )?(?:the )?difference between /, '::difference between ')

/** Match a query key against saved answers: the same words, or the one certain rewording. */
export function matchGeneralCacheEntry(
  key: GeneralCacheKey,
  entries: readonly CachedGeneralAnswer[],
  nowMs: number,
  ttlMs = GENERAL_CACHE_TTL_MS
): CacheMatchResult | null {
  const live = entries.filter((entry) => nowMs - entry.createdAt <= ttlMs)
  const exact = live.find((entry) => entry.exactKey === key.exactKey)
  if (exact) return { entry: exact, matchKind: 'exact', similarity: 1 }
  const wanted = sameAsk(key.exactKey)
  const similar = live.find((entry) => sameAsk(entry.exactKey) === wanted)
  return similar ? { entry: similar, matchKind: 'similar', similarity: 1 } : null
}

/** Deterministic token estimate used only when a provider omits input/output token counts. */
export function estimateTokensForText(text: string): number {
  const len = text.trim().length
  return len > 0 ? Math.max(1, Math.ceil(len / 4)) : 0
}
