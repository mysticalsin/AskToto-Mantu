/**
 * R11: Deterministic Smart Insertion Spacing & Mid-Sentence Case Repair.
 *
 * Pure function operating on the dictated text and a tiny window of surrounding caret characters (`before`, `after`):
 *  - Adds leading space when `before` ends with a word/closing punctuation and `text` does not start with punctuation/newline.
 *  - Adds trailing space when `after` starts with an alphanumeric word and `text` does not end with whitespace/opening bracket.
 *  - Lowercases first word mid-sentence (when `before` ends with word/comma/colon without terminal punctuation),
 *    preserving proper acronyms (API, EUR, SQL), brand/proper names (Mantu, Métis, Amaris), pronoun `I`, and URLs.
 *  - Restores terminal period between consecutive sentences cleanly when appropriate.
 */

export interface SurroundingContext {
  readonly before: string
  readonly after: string
}

export interface SmartSpacingOptions {
  /** Extra proper nouns whose leading capital is preserved mid-sentence. */
  readonly properNouns?: ReadonlySet<string>
  /** Explicitly treat this insertion as starting a new sentence after `before`. */
  readonly newSentence?: boolean
}

const DEFAULT_PROPER_NOUNS = new Set([
  'mantu',
  'amaris',
  'métis',
  'metis',
  'pulsar',
  'aigora',
  'wemanity',
  'microsoft',
  'outlook',
  'teams',
  'slack',
  'zoom',
  'google',
  'apple',
  'windows',
  'macos',
  'ios',
  'iphone',
  'ipad',
  'notion',
  'obsidian',
  'github',
  'gitlab',
  'jira',
  'linear',
  'salesforce',
  'odoo',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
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
  'english',
  'french',
  'spanish',
  'german',
  'portuguese',
  'italian',
  'europe',
  'paris',
  'london',
  'toronto',
  'montreal',
  'geneva',
  'zurich',
  'brussels'
])

const TERMINAL_END = /[.!?…。！？]["'”’)\]]*\s*$/u
const LEADING_ATTACH_PUNCT = /^[.,;:!?)\]}"'”’%\u2013\u2014\-\n\r\t ]/u
const NO_LEADING_SPACE_AFTER = /[\s(\[{"'“‘«/\-\n\r\t]$/u
const TRAILING_NO_SPACE = /[\s(\[{"'“‘«/\-\n\r\t]$/u
const ALNUM_START = /^[\p{L}\p{N}]/u
const ENDS_WITH_WORD_OR_CLOSING = /[\p{L}\p{N})”’"'\]%.,;:!?]$/u
const ENDS_WITH_WORD_CHAR = /[\p{L}\p{N}]$/u
const URL_OR_EMAIL_START = /^(?:https?:\/\/|www\.|mailto:|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,})/iu
const PRONOUN_I_START = /^I(?=$|[\s.,;:!?'"’\-)]|'(?:m|ve|ll|d)\b|’(?:m|ve|ll|d)\b)/u
const FIRST_WORD_RE = /^([\p{Lu}][\p{Ll}\p{M}]+)(?=$|[\s.,;:!?'")\]])/u
const CAPITALIZED_AFTER_RE = /^\s*([\p{Lu}][\p{Ll}\p{M}]+)/u
const LOWERCASE_AFTER_RE = /^\s*[\p{Ll}]/u

function shouldPreserveFirstWordCapital(text: string, extraProperNouns?: ReadonlySet<string>): boolean {
  if (URL_OR_EMAIL_START.test(text)) return true
  if (PRONOUN_I_START.test(text)) return true
  const match = FIRST_WORD_RE.exec(text)
  if (!match) {
    // All-caps acronyms (API, EUR, OK), mixed-case tokens (iOS, OAuth, McDonald), numbers, symbols -> preserve.
    return true
  }
  const word = match[1].toLowerCase()
  if (DEFAULT_PROPER_NOUNS.has(word)) return true
  if (extraProperNouns) {
    for (const noun of extraProperNouns) {
      if (noun.toLowerCase() === word) return true
    }
  }
  return false
}

function isMidSentenceBefore(before: string): boolean {
  const trimmedRight = before.replace(/[ \t]+$/u, '')
  if (trimmedRight.length === 0) return false
  if (/[\n\r]$/.test(trimmedRight)) return false
  if (TERMINAL_END.test(trimmedRight)) return false
  // Opening bracket/quote at start of buffer is not mid-sentence unless preceded by words.
  if (/^[(\[{"'“‘«]+$/u.test(trimmedRight)) return false
  return /[\p{L}\p{N},;:\-\u2013\u2014)\]”’"']$/u.test(trimmedRight)
}

function endsWithUnpunctuatedSentence(before: string): boolean {
  const trimmedRight = before.replace(/[ \t]+$/u, '')
  if (trimmedRight.length === 0 || /[\n\r]$/.test(trimmedRight)) return false
  if (TERMINAL_END.test(trimmedRight)) return false
  return /[\p{L}\p{N})\]]$/u.test(trimmedRight)
}

export function applySmartInsertionSpacing(
  text: string,
  surrounding: SurroundingContext,
  options: SmartSpacingOptions = {}
): string {
  if (!text || text.trim().length === 0) return text

  const before = surrounding.before ?? ''
  const after = surrounding.after ?? ''
  let core = text

  const midSentence = !options.newSentence && isMidSentenceBefore(before)

  // 1. Mid-sentence lowercase continuation (preserving acronyms, proper nouns, pronoun I, URLs).
  if (midSentence && !shouldPreserveFirstWordCapital(core, options.properNouns)) {
    core = core.charAt(0).toLowerCase() + core.slice(1)
  }

  // 2. Restore terminal period between consecutive sentences:
  //    (a) Explicit newSentence after unpunctuated `before`: prepend `. ` cleanly.
  let prefix = ''
  if (options.newSentence && endsWithUnpunctuatedSentence(before) && !LEADING_ATTACH_PUNCT.test(core)) {
    const beforeHasTrailingSpace = /[ \t]$/.test(before)
    prefix = beforeHasTrailingSpace ? '' : '. '
  } else if (
    before.length > 0 &&
    !NO_LEADING_SPACE_AFTER.test(before) &&
    ENDS_WITH_WORD_OR_CLOSING.test(before) &&
    !LEADING_ATTACH_PUNCT.test(core)
  ) {
    prefix = ' '
  }

  //    (b) Consecutive sentence following in `after`: when `core` ends with a word (no terminal punctuation)
  //        and `after` starts a new capitalized sentence (not a lowercase continuation) and we are not mid-sentence
  //        (or `core` already contains multiple words forming a sentence), restore `.` cleanly.
  const afterStartsNewSentence =
    CAPITALIZED_AFTER_RE.test(after) &&
    !LOWERCASE_AFTER_RE.test(after) &&
    !midSentence &&
    ENDS_WITH_WORD_CHAR.test(core) &&
    !TERMINAL_END.test(core) &&
    !/[,;:]$/.test(core)

  if (afterStartsNewSentence) {
    const afterWord = CAPITALIZED_AFTER_RE.exec(after)?.[1]?.toLowerCase() ?? ''
    // Avoid adding a period if `after` only starts with a proper noun/acronym right after a single fragment word.
    const wordCount = core.trim().split(/\s+/u).length
    if (wordCount >= 2 || !DEFAULT_PROPER_NOUNS.has(afterWord)) {
      core = `${core}.`
    }
  }

  // 3. Trailing space when `after` starts with an alphanumeric word and `core` does not end with whitespace/open bracket.
  let suffix = ''
  if (after.length > 0 && ALNUM_START.test(after) && !TRAILING_NO_SPACE.test(core)) {
    suffix = ' '
  }

  return `${prefix}${core}${suffix}`
}
