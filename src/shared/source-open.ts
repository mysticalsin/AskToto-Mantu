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
  const wanted = words(withoutUnconfirmed(passage))
  if (wanted.length === 0) return null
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
  if (at < 0) return null
  if (wanted.length < CERTAIN_WORDS && all.indexOf(needle, at + 1) >= 0) return null
  return starts.reduce((found, start, i) => (start <= at + 1 ? i : found), 0)
}
