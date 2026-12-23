/**
 * A recognizer that detects the language by itself can add a word in a script nobody in the meeting speaks: Parakeet
 * ended an English sentence with a Cyrillic word. No setting is read; the meeting's own lines say what it uses.
 */
const SCRIPTS = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Arabic}/u,
  /\p{Script=Hebrew}/u,
  /\p{Script=Devanagari}/u,
  /\p{Script=Thai}/u,
  // Japanese, Chinese and Korean text mix these, so they count as one.
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
]
const LATIN = 0
/** A whole line this short in a new script is a decoder slip; a longer one is someone changing language. */
const SHORT_LINE_WORDS = 2
// Japanese and Chinese write a whole sentence without a space, so a short line is short in letters too.
const SHORT_LINE_LETTERS = 8

const scriptOf = (word: string): number => SCRIPTS.findIndex((script) => script.test(word))

const isShort = (words: string[]): boolean =>
  words.length <= SHORT_LINE_WORDS && (words.join('').match(/\p{L}/gu)?.length ?? 0) <= SHORT_LINE_LETTERS

/** `text` without the words in a script the meeting has not used; empty when nothing real is left. */
export function dropForeignScript(text: string, earlier: readonly string[]): string {
  const words = text.split(/\s+/).filter(Boolean)
  const scripts = words.map(scriptOf)
  const latin = scripts.filter((script) => script === LATIN).length
  const foreign = scripts.filter((script) => script > LATIN).length
  if (foreign === 0) return text
  const used = new Set(earlier.flatMap((line) => line.split(/\s+/).map(scriptOf)))
  if (!used.has(LATIN)) return text
  const stray = (script: number): boolean => script > LATIN && !used.has(script)
  if (latin === 0) {
    return isShort(words) && scripts.every((s) => s < 0 || stray(s)) ? '' : text
  }
  // More than a short slip is someone changing language inside the line.
  const added = words.filter((_, i) => stray(scripts[i]))
  if (foreign >= latin || !isShort(added)) return text
  return words.filter((_, i) => !stray(scripts[i])).join(' ')
}
