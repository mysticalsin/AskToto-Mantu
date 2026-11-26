/**
 * Script classes and comparison units for the dictation text pipeline (G25). Pure: no I/O, no clock, no state.
 *
 * Join scripts (Chinese, Japanese, Thai) are written without spaces between words, so a recognizer's word spaces
 * are noise there, while a space between such a script and a Latin word or a digit is meaningful.
 *
 * Content units are what a text says: its words (a number keeps its separators) and, for the join scripts, its
 * single characters. Punctuation, spacing and zero-width marks are not content. Two texts with the same units, case
 * and fillers aside, say the same thing. That is what "cleanup never invents a word" means, and it is checked.
 */

/** Han, kana (with the prolonged sound mark and the iteration mark) and Thai. */
export const JOIN_CLASS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\u30fc\\u3005'
/** Han and kana only: the scripts with full-width punctuation. */
export const CJK_CLASS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u30fc\\u3005'
/** Full-width punctuation: it takes no space on either side. */
export const CJK_PUNCT_CLASS = '、。，！？：；「」『』（）・'

const JOIN_RE = new RegExp(`[${JOIN_CLASS}]`, 'u')
const CJK_RE = new RegExp(`[${CJK_CLASS}]`, 'u')
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u

export const hasJoinScript = (text: string): boolean => JOIN_RE.test(text)
export const hasCjk = (text: string): boolean => CJK_RE.test(text)
export const hasKana = (text: string): boolean => KANA_RE.test(text)
export const isJoinUnit = (unit: string): boolean => JOIN_RE.test(unit)

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’\-.,:/@_+%][\p{L}\p{M}\p{N}]+)*|[\p{S}%‰&#@§]/gu
const SPLIT_JOIN = new RegExp(`[${JOIN_CLASS}]|[^${JOIN_CLASS}]+`, 'gu')
const EDGE_JUNK = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu

/** The content units of a text, case kept. A decimal, a contraction, a hyphenated word or `B7-x9` is one unit. */
export function contentUnits(text: string): string[] {
  const units: string[] = []
  for (const token of text.normalize('NFC').matchAll(WORD)) {
    if (!/[\p{L}\p{M}\p{N}]/u.test(token[0])) {
      units.push(token[0])
      continue
    }
    for (const part of token[0].matchAll(SPLIT_JOIN)) {
      const word = part[0].replace(EDGE_JUNK, '').replace(/’/g, "'")
      if (word) units.push(word)
    }
  }
  return units
}

/** Fillers that carry no meaning. Deliberately short: "mm", "em", "hum", "like", "you know" can all mean something. */
const LATIN_FILLER_BODY = 'u+h+m*|u+m+|erm+|er|h+m+|m{3,}|euh+|ehm+|emm+'
export { LATIN_FILLER_BODY }
const LATIN_FILLER = new RegExp(`^(?:${LATIN_FILLER_BODY})$`, 'i')
export const isLatinFiller = (unit: string): boolean => LATIN_FILLER.test(unit)

/** Join-script fillers, longest first; the cleanup removes them only where they stand alone or open a clause. */
export const JOIN_FILLERS: readonly string[] = [
  'えーっと',
  'えーと',
  'ええと',
  'えっと',
  'あのう',
  'あのー',
  '呃',
  'เอ่อ',
  'เอ้อ'
]

/** The units without any filler, so two texts can be compared on what was said. */
export function stripFillerUnits(units: readonly string[]): string[] {
  const out: string[] = []
  let run = ''
  const flush = (): void => {
    if (!run) return
    let rest = run
    for (const filler of JOIN_FILLERS) rest = rest.split(filler).join('')
    out.push(...Array.from(rest))
    run = ''
  }
  for (const unit of units) {
    if (isJoinUnit(unit)) {
      run += unit
      continue
    }
    flush()
    if (!isLatinFiller(unit)) out.push(unit)
  }
  flush()
  return out
}

/** Upper-case the first character only when that cannot change the length (so not `ß`). */
export function upperFirst(word: string): string {
  const first = Array.from(word)[0] ?? ''
  const upper = first.toUpperCase()
  return upper.length === first.length ? upper + word.slice(first.length) : word
}

/**
 * A word may differ from the spoken one only by an upper-cased first letter, and only when it was all lower case
 * (a sentence start, the pronoun "i"). `John` to `john` or `McDonald` to `Mcdonald` is a changed name.
 */
export function caseCompatible(raw: string, candidate: string): boolean {
  return raw === candidate || (raw === raw.toLowerCase() && candidate === upperFirst(raw))
}
