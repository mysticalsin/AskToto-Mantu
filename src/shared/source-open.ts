/** "Where does this come from?": what Mantu Intelligence asks the app to open, and how the passage is found. */
import { withoutUnconfirmed } from './unconfirmed'

export interface OpenSourceRequest {
  /** The meeting's key in the current account's index, never a path. */
  file: string
  /** The words to show in the transcript; '' when the line is about the whole meeting. */
  passage: string
}

export type OpenSourceResult = { ok: true } | { ok: false; error: string }

/** Longer than any quote the brain keeps; only bounds what crosses the process boundary. */
export const PASSAGE_MAX_CHARS = 2000

/** A short quote said twice could be either line. */
const CERTAIN_WORDS = 3

const words = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * The line where the quoted words start, or null. Only the same words in the same order count (case, accents and
 * punctuation aside): a near match would point a person at something nobody said.
 */
export function findPassage(lines: ReadonlyArray<{ text: string }>, passage: string): number | null {
  const found = occurrences(lines, passage)
  if (found.count === 0 || (found.short && found.count > 1)) return null
  return found.line
}

/** Why no line is marked: the words were said, but too often and too few to know which time is meant. */
export function saidMoreThanOnce(lines: ReadonlyArray<{ text: string }>, passage: string): boolean {
  const found = occurrences(lines, passage)
  return found.short && found.count > 1
}

function occurrences(
  lines: ReadonlyArray<{ text: string }>,
  passage: string
): { line: number; count: number; short: boolean } {
  const wanted = words(withoutUnconfirmed(passage))
  const none = { line: -1, count: 0, short: false }
  if (wanted.length === 0) return none
  const needle = ` ${wanted.join(' ')} `
  // The transcript as one run of words, remembering where each line starts (a quote may run over two lines).
  let all = ' '
  const starts = lines.map((line) => {
    const at = all.length
    const said = words(line.text).join(' ')
    if (said) all += `${said} `
    return at
  })
  const at = all.indexOf(needle)
  if (at < 0) return none
  return {
    line: starts.reduce((found, start, i) => (start <= at + 1 ? i : found), 0),
    count: all.indexOf(needle, at + 1) >= 0 ? 2 : 1,
    short: wanted.length < CERTAIN_WORDS
  }
}
