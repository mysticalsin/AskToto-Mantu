/**
 * V6: Word-Boundary Integrity Guard, Assistant Preamble Stripper, and Finishing Budget Race. Pure.
 *
 * - `guardWordBoundaries`: detects accidental multi-word fusion or single-word shredding
 *   (>=3 pieces) and restores the safe pre-transform text.
 * - `stripAssistantPreamble`: removes assistant wrappers not spoken by the user and repairs
 *   numeric idioms ("1 more time" -> "one more time").
 * - `raceFinishingBudget`: enforces a single hard deadline (`fast` 1500ms, `balanced` 8000ms,
 *   `thorough` 12000ms) so optional polish never stalls local text delivery.
 */

export type FinishingBudgetMode = 'fast' | 'balanced' | 'thorough'

export const FINISHING_BUDGET_MS: Readonly<Record<FinishingBudgetMode, number>> = {
  fast: 1500,
  balanced: 8000,
  thorough: 12000
}

const MAX_UNRECOGNIZED_LETTERS = 40
const MAX_FUSED_FRAGMENTS = 8
const MIN_SHRED_PIECES = 3

const SKIPPED_NON_WORD_SPANS =
  /https?:\/\/[^\s]+|mailto:[^\s]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?:[a-z]:[\\/]|\\\\)[^\s]+/giu

const LATIN_WORD_RE = /\p{Script=Latin}+/gu

const ASSISTANT_PREAMBLE_PATTERNS: readonly RegExp[] = [
  /^(?:(?:sure|certainly|of\s+course|okay|ok)[,!.\s]+)?here(?:'s|’s|\s+is)\s+(?:the\s+)?(?:cleaned|polished|corrected|edited|revised|formatted|updated|final)(?:\s+(?:text|version|transcript|output|message|draft))?\s*:\s*/i,
  /^(?:final|cleaned|polished|corrected|edited|revised|formatted)\s+(?:version|text|transcript|output|draft)\s*:\s*/i,
  /^(?:output|result|transcript|cleaned|polished|corrected)\s*:\s*/i
]

const NUMERIC_IDIOM_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b1(\s+more\s+(?:time|thing|second|minute|moment|day|week|step|chance|try|question|point|item))\b/gi, 'one$1'],
  [/\b1(\s+of\s+(?:the|our|my|your|his|her|their|those|these|us|them))\b/gi, 'one$1'],
  [/\b(no)\s+1\b/gi, '$1 one'],
  [/\b(at)\s+1(\s+point)\b/gi, '$1 one$2'],
  [/\b(on)\s+1(\s+hand)\b/gi, '$1 one$2'],
  [/\b1\s+by\s+1\b/gi, 'one by one']
]

function extractLatinWords(text: string): string[] {
  const scrubbed = text.replace(SKIPPED_NON_WORD_SPANS, ' ')
  const matches = scrubbed.match(LATIN_WORD_RE)
  return matches ? matches.map((w) => w.toLowerCase()) : []
}

function buildKnownSet(beforeWords: readonly string[], knownTerms?: readonly string[]): Set<string> {
  const known = new Set<string>(beforeWords)
  if (!knownTerms) return known
  for (const term of knownTerms) {
    const trimmed = term.trim().toLowerCase()
    if (!trimmed) continue
    known.add(trimmed)
    const compact = trimmed.replace(/[^a-z\p{Script=Latin}]/gu, '')
    if (compact) known.add(compact)
    for (const part of extractLatinWords(trimmed)) {
      known.add(part)
    }
  }
  return known
}

function detectAccidentalFusion(
  beforeWords: readonly string[],
  afterWords: readonly string[],
  known: ReadonlySet<string>
): boolean {
  let totalFusedFragments = 0

  // Precompute all concatenations of 2..12 consecutive `beforeWords` for fast lookup.
  const fusedBeforeMap = new Map<string, number>()
  for (let i = 0; i < beforeWords.length; i += 1) {
    let joined = beforeWords[i] as string
    const maxLen = Math.min(beforeWords.length, i + 12)
    for (let j = i + 1; j < maxLen; j += 1) {
      joined += beforeWords[j] as string
      const count = j - i + 1
      const existing = fusedBeforeMap.get(joined)
      if (existing === undefined || count > existing) {
        fusedBeforeMap.set(joined, count)
      }
    }
  }

  for (const word of afterWords) {
    if (known.has(word)) continue
    if (word.length > MAX_UNRECOGNIZED_LETTERS) return true
    const fusedCount = fusedBeforeMap.get(word)
    if (fusedCount !== undefined) {
      // Unrecognized fused token built by concatenating consecutive input words.
      totalFusedFragments += fusedCount
      if (fusedCount >= 2 || totalFusedFragments > MAX_FUSED_FRAGMENTS) {
        return true
      }
    }
  }

  // Catch extreme multi-fragment fusion (>8 fragments) even beyond the 12-word window.
  if (beforeWords.length > MAX_FUSED_FRAGMENTS && afterWords.length > 0) {
    const fullBefore = beforeWords.join('')
    for (const word of afterWords) {
      if (!known.has(word) && word.length >= 24 && fullBefore.includes(word)) {
        return true
      }
    }
  }

  return false
}

function detectWordShredding(beforeWords: readonly string[], afterWords: readonly string[]): boolean {
  if (afterWords.length < MIN_SHRED_PIECES) return false
  const afterSet = new Set(afterWords)

  // Map every 3..8 consecutive `afterWords` concatenation so each check is O(1).
  const shreddedAfterSet = new Set<string>()
  for (let i = 0; i < afterWords.length; i += 1) {
    let joined = afterWords[i] as string
    const maxLen = Math.min(afterWords.length, i + 8)
    for (let j = i + 1; j < maxLen; j += 1) {
      joined += afterWords[j] as string
      if (j - i + 1 >= MIN_SHRED_PIECES) {
        shreddedAfterSet.add(joined)
      }
    }
  }

  for (const word of beforeWords) {
    if (word.length < 4 || afterSet.has(word)) continue
    if (shreddedAfterSet.has(word)) return true
  }

  return false
}

/**
 * Guards word boundaries across a transform. Restores `before` whenever `after`
 * accidentally fuses words (>40 letters, >8 fragments, or unrecognized fused tokens)
 * or shreds a single word into >=3 consecutive pieces.
 */
export function guardWordBoundaries(
  before: string,
  after: string,
  knownTerms?: readonly string[]
): string {
  if (!before) return after
  if (!after || after.trim().length === 0) return before
  if (before === after) return after

  const beforeWords = extractLatinWords(before)
  const afterWords = extractLatinWords(after)
  if (beforeWords.length === 0 || afterWords.length === 0) return after

  const known = buildKnownSet(beforeWords, knownTerms)
  if (detectAccidentalFusion(beforeWords, afterWords, known)) return before
  if (detectWordShredding(beforeWords, afterWords)) return before

  return after
}

/**
 * Strips assistant preambles ("Here's the cleaned text:", "Final version:") when
 * they were not spoken in `raw`, and restores natural wording for numeric idioms.
 */
export function stripAssistantPreamble(candidate: string, raw: string): string {
  if (!candidate) return candidate

  let out = candidate.trim()
  const rawTrimmed = raw.trim()

  for (const pattern of ASSISTANT_PREAMBLE_PATTERNS) {
    const match = pattern.exec(out)
    if (!match) continue
    // Do not strip if the user actually spoke the same prefix.
    if (pattern.test(rawTrimmed)) break
    const stripped = out.slice(match[0].length).trim()
    if (stripped.length > 0) {
      out = stripped
      break
    }
  }

  // Strip wrapper quotes introduced by an assistant when the spoken raw text had none.
  if (
    out.length >= 2 &&
    ((out.startsWith('"') && out.endsWith('"') && !rawTrimmed.startsWith('"')) ||
      (out.startsWith('\u201C') && out.endsWith('\u201D') && !rawTrimmed.startsWith('\u201C')))
  ) {
    out = out.slice(1, -1).trim()
  }

  for (const [pattern, replacement] of NUMERIC_IDIOM_RULES) {
    out = out.replace(pattern, replacement)
  }

  return out
}

/**
 * Races an async finishing pass against a single hard budget deadline so optional
 * polish never delays fast local dictation delivery.
 */
export function raceFinishingBudget<T>(
  work: () => Promise<T>,
  fallback: T,
  mode: FinishingBudgetMode
): Promise<T> {
  const budgetMs = FINISHING_BUDGET_MS[mode]
  return new Promise<T>((resolve) => {
    let settled = false
    const finish = (value: T): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(fallback), budgetMs)
    try {
      Promise.resolve(work()).then(
        (value) => finish(value),
        () => finish(fallback)
      )
    } catch {
      finish(fallback)
    }
  })
}
