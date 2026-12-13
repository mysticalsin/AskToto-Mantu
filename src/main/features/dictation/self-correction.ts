/**
 * V2: Spoken Self-Correction, Whitelisted Stutter Collapse, and Phrase Retractions. Pure.
 *
 * Handles three high-precision repair families with fail-closed vetoes:
 *  1. Phrase retractions (strong cues and >=2-word weak cues).
 *  2. Guarded inline 1-word repairs ("X or Y, sorry", "X, or rather Y", "X, I mean Y",
 *     "X, no, Y", "X. Actually no Y.") with semantic and boundary vetoes.
 *  3. Strict 14-word whitelist adjacent stutter collapse preserving proper-noun case.
 */

const WORD_SRC = "[\\p{L}\\p{N}]+(?:['’\\-][\\p{L}\\p{N}]+)*"

const STUTTER_WHITELIST: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'i',
  'we',
  'he',
  'she',
  'it',
  'they',
  'my',
  'your',
  "i'm",
  "we're",
  "that's"
])

const FILLER_WORDS: ReadonlySet<string> = new Set([
  'um',
  'uh',
  'uhm',
  'erm',
  'er',
  'ah',
  'hm',
  'hmm',
  'oh',
  'well',
  'like'
])

const DETERMINERS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'this',
  'that',
  'these',
  'those',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their'
])

const YES_NO_START: ReadonlySet<string> = new Set([
  'yes',
  'yeah',
  'yep',
  'yup',
  'no',
  'nope',
  'maybe',
  'ok',
  'okay',
  'sure',
  'true',
  'false'
])

const YES_NO_END: ReadonlySet<string> = new Set([
  'maybe',
  'perhaps',
  'possibly',
  'probably',
  'yes',
  'no',
  'never',
  'none',
  'nothing'
])

const DEADLINE_WORDS: ReadonlySet<string> = new Set([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'mon',
  'tue',
  'tues',
  'wed',
  'thu',
  'thur',
  'thurs',
  'fri',
  'sat',
  'sun',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'today',
  'tomorrow',
  'tonight',
  'yesterday',
  'noon',
  'midnight',
  'weekend',
  'eod',
  'eow',
  'eom',
  'q1',
  'q2',
  'q3',
  'q4'
])

const DEADLINE_PATTERN = /^(?:\d{1,2}(?::\d{2})?(?:am|pm|h\d{0,2})|\d{1,2}(?:st|nd|rd|th))$/i

const STRONG_CUE_RE =
  /(?<![\p{L}\p{N}_-])(?:(?:actually|sorry|wait|no)[, ]+)?(scratch\s+that|strike\s+that|scrap\s+that|never\s+mind|cancel\s+that|forget\s+that)(?![\p{L}\p{N}_-])/iu

const WEAK_CUE_RE =
  /(?<![\p{L}\p{N}_-])(no\s+wait|wait\s+no|no\s+actually|actually\s+no|sorry\s+no|wait\s+actually)(?![\p{L}\p{N}_-])/iu

const OR_SORRY_RE = new RegExp(
  `(?<![\\p{L}\\p{N}'’\\-])(${WORD_SRC}),?\\s+or\\s+(${WORD_SRC}),\\s*sorry(?![\\p{L}\\p{N}'’\\-])`,
  'giu'
)

const OR_RATHER_RE = new RegExp(
  `(?<![\\p{L}\\p{N}'’\\-])(${WORD_SRC}),?\\s+or\\s+rather,?\\s+(${WORD_SRC})(?![\\p{L}\\p{N}'’\\-])`,
  'giu'
)

const INLINE_CUE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}'’\\-])(${WORD_SRC})([,.!?])\\s*(i\\s+mean|actually\\s+no|no)(,)?\\s+(${WORD_SRC})(?![\\p{L}\\p{N}'’\\-])`,
  'giu'
)

const ADJACENT_STUTTER_RE =
  /(?<![\p{L}\p{N}'’\-])([\p{L}]+(?:['’][\p{L}]+)?)([ \t]+)([\p{L}]+(?:['’][\p{L}]+)?)(?![\p{L}\p{N}'’\-])/gu

const DEFINITIONAL_PREFIX_RE =
  /(?:when\s+(?:i|we|you)\s+say|if\s+(?:i|we|you)\s+say|what\s+(?:i|we)\s+mean\s+by|by\s+saying|saying|say)\s+$/i

const FRONTED_BY_RE = /(?:^|[.!?]\s+|\n)by\s+$/i

function normalizeApostrophe(word: string): string {
  return word.replace(/’/g, "'").toLowerCase()
}

function upperFirstLatin(word: string): string {
  if (!/^\p{Ll}/u.test(word)) return word
  return word.charAt(0).toUpperCase() + word.slice(1)
}

function isDeadlineWord(lower: string): boolean {
  return DEADLINE_WORDS.has(lower) || DEADLINE_PATTERN.test(lower)
}

function countSubstantiveWords(segment: string): number {
  const words = segment.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []
  let count = 0
  for (const w of words) {
    if (!FILLER_WORDS.has(normalizeApostrophe(w))) count += 1
  }
  return count
}

function findRetractionStart(text: string, cueStart: number): number {
  let cursor = cueStart
  // Trim whitespace and clause punctuation directly before the cue.
  while (cursor > 0 && /[\s,;:]/.test(text.charAt(cursor - 1))) cursor -= 1
  // If the cue starts right after a sentence break ("Ship Monday. Scratch that."), retract that sentence.
  if (cursor > 0 && /[.!?]/.test(text.charAt(cursor - 1))) {
    cursor -= 1
    while (cursor > 0 && /[.!?\s]/.test(text.charAt(cursor - 1))) cursor -= 1
  }
  // Walk back to the previous sentence or line boundary.
  for (let i = cursor - 1; i >= 0; i -= 1) {
    const ch = text.charAt(i)
    if (ch === '\n') return i + 1
    if (/[.!?]/.test(ch) && i + 1 < cursor && /\s/.test(text.charAt(i + 1))) {
      let start = i + 1
      while (start < cursor && /[ \t]/.test(text.charAt(start))) start += 1
      return start
    }
  }
  return 0
}

function applyOneRetraction(
  text: string,
  cueRe: RegExp,
  minReplacementWords: number,
  requirePauseAfterSentenceBreak: boolean
): string | null {
  const match = cueRe.exec(text)
  if (!match || match.index === undefined) return null

  const cueStart = match.index
  const cueEnd = cueStart + match[0].length
  const beforeCueTrimmed = text.slice(0, cueStart).replace(/[ \t]+$/, '')
  const afterSentenceBreak = /[.!?]$/.test(beforeCueTrimmed)
  if (requirePauseAfterSentenceBreak && afterSentenceBreak && !/^[,.;:!?]/.test(text.slice(cueEnd))) {
    return null
  }

  const retractStart = findRetractionStart(text, cueStart)
  const retractedSlice = text.slice(retractStart, cueStart)
  if (countSubstantiveWords(retractedSlice) === 0) return null

  let afterCursor = cueEnd
  while (afterCursor < text.length && /[\s,.;:!?]/.test(text.charAt(afterCursor))) {
    afterCursor += 1
  }

  const remainder = text.slice(afterCursor)
  const nextSentenceEnd = remainder.search(/[.!?\n]/)
  const replacementClause = nextSentenceEnd === -1 ? remainder : remainder.slice(0, nextSentenceEnd)
  if (countSubstantiveWords(replacementClause) < minReplacementWords) return null

  const prefix = text.slice(0, retractStart)
  if (!remainder) {
    return prefix.replace(/[ \t]+$/, '')
  }

  const atSentenceStart = retractStart === 0 || /(?:[.!?]\s+|\n)$/.test(prefix)
  const styledRemainder = atSentenceStart ? upperFirstLatin(remainder) : remainder
  return `${prefix}${styledRemainder}`
}

function applyPhraseRetractions(text: string): string {
  let out = text
  for (let i = 0; i < 6; i += 1) {
    const strongNext = applyOneRetraction(out, STRONG_CUE_RE, 0, false)
    if (strongNext !== null && strongNext !== out) {
      out = strongNext
      continue
    }
    const weakNext = applyOneRetraction(out, WEAK_CUE_RE, 2, true)
    if (weakNext !== null && weakNext !== out) {
      out = weakNext
      continue
    }
    break
  }
  return out
}

function nextWordAfter(text: string, index: number): string | null {
  const match = /^[ \t]+([\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*)/u.exec(text.slice(index))
  return match ? (match[1] as string) : null
}

function trailingWordsInSentence(text: string, index: number): number {
  const rest = text.slice(index)
  const boundary = rest.search(/[.!?\n]/)
  const slice = boundary === -1 ? rest : rest.slice(0, boundary)
  const words = slice.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)
  return words ? words.length : 0
}

function matchReplacementCase(original: string, replacement: string, atSentenceStart: boolean): string {
  if (atSentenceStart && /^\p{Lu}/u.test(original) && /^\p{Ll}/u.test(replacement)) {
    return upperFirstLatin(replacement)
  }
  return replacement
}

function isAtSentenceStart(text: string, offset: number): boolean {
  const before = text.slice(0, offset)
  return offset === 0 || /(?:^|[.!?]\s+|\n)[("'\u201C\u2018]*$/.test(before)
}

function applyInlineWordRepairs(text: string): string {
  let out = text

  out = out.replace(OR_SORRY_RE, (match, x: string, y: string, offset: number) => {
    const xLower = x.toLowerCase()
    const yLower = y.toLowerCase()
    if (xLower === yLower) return match
    const afterY = nextWordAfter(out, offset + match.length)
    if (afterY && afterY.toLowerCase() === xLower) return match
    return matchReplacementCase(x, y, isAtSentenceStart(out, offset))
  })

  out = out.replace(OR_RATHER_RE, (match, x: string, y: string, offset: number) => {
    const xLower = x.toLowerCase()
    const yLower = y.toLowerCase()
    if (xLower === yLower) return match
    const afterY = nextWordAfter(out, offset + match.length)
    if (afterY && afterY.toLowerCase() === xLower) return match
    if (DETERMINERS.has(yLower) && !DETERMINERS.has(xLower)) return match
    return matchReplacementCase(x, y, isAtSentenceStart(out, offset))
  })

  out = out.replace(
    INLINE_CUE_RE,
    (match, x: string, sep: string, cueRaw: string, cueComma: string | undefined, y: string, offset: number) => {
      const xLower = x.toLowerCase()
      const yLower = y.toLowerCase()
      const cue = cueRaw.toLowerCase().replace(/\s+/g, ' ')

      // Bare "no" requires a comma after it ("X, no, Y") to avoid matching "Sorry, no problem".
      if (cue === 'no' && !cueComma) return match
      if (xLower === yLower) return match
      if (cue === 'no' && (YES_NO_START.has(xLower) || YES_NO_END.has(yLower))) return match

      const endOffset = offset + match.length
      const afterY = nextWordAfter(out, endOffset)
      // Veto multi-word noun phrases like "red folder, I mean blue folder".
      if (afterY && afterY.toLowerCase() === xLower) return match
      if (DETERMINERS.has(yLower) && !DETERMINERS.has(xLower)) return match

      // Veto definitional "when I say X, I mean Y" and "By X, I mean Y" except fronted deadlines.
      const beforeX = out.slice(0, offset)
      if (cue === 'i mean') {
        if (DEFINITIONAL_PREFIX_RE.test(beforeX)) return match
        if (FRONTED_BY_RE.test(beforeX) && !(isDeadlineWord(xLower) && isDeadlineWord(yLower))) {
          return match
        }
      }

      // Veto cross-sentence swaps when more than 2 trailing words follow Y.
      if (/[.!?]/.test(sep) && trailingWordsInSentence(out, endOffset) > 2) {
        return match
      }

      return matchReplacementCase(x, y, isAtSentenceStart(out, offset))
    }
  )

  return out
}

function collapseWhitelistedStutters(text: string): string {
  let out = text
  for (let i = 0; i < 6; i += 1) {
    const next = out.replace(ADJACENT_STUTTER_RE, (match, w1: string, _space: string, w2: string) => {
      const norm1 = normalizeApostrophe(w1)
      const norm2 = normalizeApostrophe(w2)
      if (norm1 !== norm2 || !STUTTER_WHITELIST.has(norm1)) return match
      // Preserve proper-noun capitalization transitions such as "the The Office".
      if (w1 === w1.toLowerCase() && w2 !== w2.toLowerCase() && norm1 !== 'i' && norm1 !== "i'm") {
        return match
      }
      return w1
    })
    if (next === out) break
    out = next
  }
  return out
}

/**
 * Applies spoken self-corrections, phrase retractions, and whitelisted stutter collapse.
 */
export function applySelfCorrections(text: string): string {
  if (!text) return text
  const repaired = applyInlineWordRepairs(text)
  const retracted = applyPhraseRetractions(repaired)
  return collapseWhitelistedStutters(retracted)
}
