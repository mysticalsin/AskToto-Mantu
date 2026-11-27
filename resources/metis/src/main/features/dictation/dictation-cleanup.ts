/**
 * Deterministic, rule-based cleanup of recognized dictation (G25). Pure.
 *
 * The rules change only how a text is written: spacing, punctuation, sentence capitals, the pronoun "I", fillers
 * that mean nothing and the spacing conventions of Chinese, Japanese and Thai. They never add a word, never drop one
 * that carries meaning (negations, hedges, names and numbers stay as spoken) and never change the letters of a word
 * except to upper-case the first letter of an all-lower-case one. No closing full stop is invented either.
 *
 * `verifyNoInvention` is the one arbiter of that promise: the pipeline uses a cleaned text only when it passes.
 */
import {
  CJK_CLASS,
  CJK_PUNCT_CLASS,
  JOIN_CLASS,
  LATIN_FILLER_BODY,
  caseCompatible,
  contentUnits,
  hasJoinScript,
  hasKana,
  stripFillerUnits,
  upperFirst
} from './dictation-script'

/** Whether `candidate` says exactly what `raw` said, apart from spacing, punctuation, fillers and sentence case. */
export function verifyNoInvention(raw: string, candidate: string): boolean {
  const spoken = stripFillerUnits(contentUnits(raw))
  const written = stripFillerUnits(contentUnits(candidate))
  return spoken.length === written.length && spoken.every((unit, i) => caseCompatible(unit, written[i] as string))
}

/** One clean line: invisible marks dropped, every run of whitespace a single space, no leading or trailing space. */
export function collapseWhitespace(text: string): string {
  return text
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// A filler is a whole word, not part of a longer word, a hyphenated word, a contraction or a token such as `a,um`.
const LATIN_FILLERS = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}'’\\-]|[\\p{L}\\p{M}\\p{N}][.,:/@_+%])(?:${LATIN_FILLER_BODY})(?![\\p{L}\\p{M}\\p{N}'’\\-]|[.,:/@_+%][\\p{L}\\p{M}\\p{N}])[,;:]*`,
  'giu'
)
const CLAUSE_START = '(?<=^|[\\s、。，！？,.!?])'
const CLAUSE_END = '(?=$|[\\s、。，！？,.!?])'
/** Japanese fillers open a clause; Chinese and Thai fillers are single syllables, removed only when they stand alone. */
const JA_FILLERS = new RegExp(`${CLAUSE_START}(?:えーっと|えーと|ええと|えっと|あのう|あのー)[、，,]*`, 'gu')
const STANDALONE_FILLERS = new RegExp(`${CLAUSE_START}(?:呃+|เอ่อ|เอ้อ)${CLAUSE_END}[、，,]*`, 'gu')

function removeFillers(text: string): string {
  return text
    .replace(LATIN_FILLERS, ' ')
    .replace(JA_FILLERS, ' ')
    .replace(STANDALONE_FILLERS, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:、，]+/, '')
    .trim()
}

const FRENCH_MARK = /(?<=\p{L})(?=[;:!?])/gu
const PROTECTED_SPANS: readonly RegExp[] = [
  /[a-z][a-z0-9+.-]*:\/\/[^\s]+/giu,
  // A host:port with no scheme. The colon sits after a letter, so French spacing would open it.
  /\blocalhost:\d{1,5}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z0-9-]{2,}:\d{1,5}\b/giu,
  /mailto:[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu,
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu,
  /\d{1,2}(?:\s?h\s?:?\s*|\s*:\s*)\d{2}/giu,
  /(?:[a-z]:[\\/]|\\\\)[^\s]+/giu
]

/** A url, email, clock time or file path. French spacing must not open a gap inside one. */
function frenchProtectedSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const pattern of PROTECTED_SPANS) {
    for (const match of text.matchAll(pattern)) {
      const at = match.index ?? 0
      const kept = match[0].replace(/[;:!?.,)]+$/u, '')
      if (kept.length > 0) spans.push([at, at + kept.length])
    }
  }
  return spans
}

function spaceFrenchMarks(text: string): string {
  const spans = frenchProtectedSpans(text)
  return text.replace(FRENCH_MARK, (_gap, offset: number) =>
    spans.some(([start, end]) => offset >= start && offset < end) ? '' : ' '
  )
}

const FULL_WIDTH: Record<'ja' | 'zh', Record<string, string>> = {
  ja: { ',': '、', '.': '。', '?': '？', '!': '！', ':': '：', ';': '；' },
  zh: { ',': '，', '.': '。', '?': '？', '!': '！', ':': '：', ';': '；' }
}
const AFTER_CJK = new RegExp(`([${CJK_CLASS}])\\s*([,.?!:;])(?!\\d)\\s*`, 'gu')

function tidyPunctuation(text: string, language: string): string {
  const table = FULL_WIDTH[hasKana(text) ? 'ja' : 'zh']
  const widened = text.replace(AFTER_CJK, (_m, char: string, mark: string) => `${char}${table[mark] ?? mark}`)
  // French sets ; : ! ? off from the word before them, but not inside a url, an email, a time or a path.
  const spaced = language === 'fr' ? spaceFrenchMarks(widened) : widened
  return spaced
    .replace(language === 'fr' ? /\s+(?=,)/g : /\s+(?=[,;:!?])/g, '')
    .replace(/\s{2,}(?=[;:!?])/g, ' ')
    .replace(/\s+(?=\.(?:\s|$|[)"'”]))/g, '')
    .replace(/[,;:]+\s*(?=[.!?](?:\s|$)|[。！？])/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const JOIN_GAP = new RegExp(`(?<=[${JOIN_CLASS}])\\s+(?=[${JOIN_CLASS}])`, 'gu')
const PUNCT_GAP_BEFORE = new RegExp(`\\s+(?=[${CJK_PUNCT_CLASS}])`, 'gu')
const PUNCT_GAP_AFTER = new RegExp(`(?<=[${CJK_PUNCT_CLASS}])\\s+`, 'gu')
const LATIN_AFTER_JOIN = new RegExp(`([${JOIN_CLASS}])(?=[\\p{Script=Latin}0-9])`, 'gu')
const JOIN_AFTER_LATIN = new RegExp(`([\\p{Script=Latin}0-9])(?=[${JOIN_CLASS}])`, 'gu')

/** Join scripts take no space between their characters; a Latin word or a digit run is set off by exactly one. */
function spaceScripts(text: string): string {
  if (!hasJoinScript(text)) return text
  return text
    .replace(JOIN_GAP, '')
    .replace(PUNCT_GAP_BEFORE, '')
    .replace(PUNCT_GAP_AFTER, '')
    .replace(LATIN_AFTER_JOIN, '$1 ')
    .replace(JOIN_AFTER_LATIN, '$1 ')
    .trim()
}

const ABBREVIATIONS = new Set([
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'sr',
  'sra',
  'st',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'p.m',
  'a.m'
])
const SENTENCE_START = /(^|[.!?…]\s+)([¿¡"'“‘«(\[]*)(\p{Ll}[\p{L}\p{M}\p{N}]*(?:['’\-.,:/@_+%][\p{L}\p{M}\p{N}]+)*)/gu
const PRONOUN_I = /(?<![\p{L}\p{M}\p{N}'’.\-])i(?![\p{L}\p{M}\p{N}\-]|\.\p{L})/gu

function capitalise(text: string, language: string): string {
  // Sentence rules are for spaced scripts: a Latin word inside Chinese or Japanese text is left as it is.
  if (hasJoinScript(text)) return text
  const base = language === 'en' ? text.replace(PRONOUN_I, 'I') : text
  return base.replace(SENTENCE_START, (match, lead: string, quote: string, word: string, offset: number) => {
    if (lead) {
      const before = /(?:^|[\s(])([\p{L}.]+)$/u.exec(base.slice(0, offset))
      if (before && ABBREVIATIONS.has((before[1] as string).toLowerCase())) return match
    }
    // `iPhone` and `eBay` are spelled that way on purpose: only an all-lower-case Latin word takes a capital.
    if (word !== word.toLowerCase() || !/^\p{Script=Latin}/u.test(word)) return match
    return `${lead}${quote}${upperFirst(word)}`
  })
}

/**
 * The corrected revision of a recognized text. `language` is a lower-case primary language code or `und`. The result
 * is meant to be checked with `verifyNoInvention` against the same raw text before it is used.
 */
export function cleanupDictationText(raw: string, language: string): string {
  const pass = (input: string): string =>
    capitalise(spaceScripts(tidyPunctuation(removeFillers(collapseWhitespace(input)), language)), language)
  // One pass can expose what the next sees (joining spaces makes a lone filler standalone), so run to a fixed point:
  // cleaning clean text changes nothing.
  let text = pass(raw)
  for (let i = 0; i < 3; i++) {
    const next = pass(text)
    if (next === text) break
    text = next
  }
  return text
}
